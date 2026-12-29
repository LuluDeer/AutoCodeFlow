/**
 * R16 净室借鉴：本地凭据密文库（OS safeStorage 信封 + fail-closed）。
 *
 * 纪律：
 *   · 落盘只允许 `enc:ss:` 信封（../token-crypto 产出的 safeStorage 密文），
 *     **绝不明文落盘**——加密不可用时 `put` 直接抛 encryption_unavailable；
 *   · 明文只在 `get` 的返回值里出现给主进程内部消费，绝不进 renderer；
 *   · `vault.json` 目录 0700、文件 0600，原子写（tmp + rename）；
 *   · 只存 credentialRef / 信封 / 元数据，不存任何明文派生摘要。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { decryptToken, encryptToken, isValueEncrypted } from "../token-crypto";
import { SAFE_ID_PATTERN, VaultError, type CredentialMeta } from "./types";

interface StoredCredential extends CredentialMeta {
  envelope: string;
}

interface VaultFile {
  version: 1;
  credentials: Record<string, StoredCredential>;
}

const VAULT_FILE = "vault.json";
const MAX_SECRET_LENGTH = 16 * 1024;

function emptyVault(): VaultFile {
  return { version: 1, credentials: {} };
}

export interface CredentialStoreOptions {
  now?: () => number;
}

export class CredentialStore {
  private readonly file: string;
  private readonly now: () => number;
  private data: VaultFile | null = null;

  constructor(
    private readonly dir: string,
    opts: CredentialStoreOptions = {},
  ) {
    this.file = path.join(dir, VAULT_FILE);
    this.now = opts.now ?? (() => Date.now());
  }

  private load(): VaultFile {
    if (this.data) return this.data;
    if (!fs.existsSync(this.file)) {
      this.data = emptyVault();
      return this.data;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      throw new VaultError("vault_corrupt", "credential vault file is not valid JSON");
    }
    if (
      !parsed ||
      typeof parsed !== "object" ||
      (parsed as { version?: unknown }).version !== 1 ||
      typeof (parsed as { credentials?: unknown }).credentials !== "object" ||
      (parsed as { credentials?: unknown }).credentials === null
    ) {
      throw new VaultError("vault_corrupt", "credential vault file has an unsupported shape");
    }
    this.data = parsed as VaultFile;
    return this.data;
  }

  private persist(data: VaultFile): void {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(this.dir, `${VAULT_FILE}.${process.pid}.${Date.now()}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.file);
    try {
      fs.chmodSync(this.file, 0o600);
    } catch {
      /* 某些文件系统不支持 chmod；安全边界靠目录 0700 兜底 */
    }
  }

  list(): CredentialMeta[] {
    const data = this.load();
    return Object.values(data.credentials)
      .map((c) => ({ ref: c.ref, label: c.label, createdAt: c.createdAt, updatedAt: c.updatedAt }))
      .sort((a, b) => a.ref.localeCompare(b.ref));
  }

  has(ref: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.load().credentials, ref);
  }

  put(ref: string, plaintext: string, label?: string | null): CredentialMeta {
    if (!SAFE_ID_PATTERN.test(ref)) throw new VaultError("credential_ref_invalid");
    if (typeof plaintext !== "string" || plaintext.length === 0) {
      throw new VaultError("credential_empty");
    }
    if (plaintext.length > MAX_SECRET_LENGTH) throw new VaultError("credential_too_long");
    const cleanLabel =
      typeof label === "string" && label.trim() !== "" ? label.trim().slice(0, 128) : null;
    // fail-closed：无 OS 加密即拒绝，绝不降级明文落盘。
    const envelope = encryptToken(plaintext, { requireEncryption: true });
    if (!envelope || !isValueEncrypted(envelope)) {
      throw new VaultError("encryption_unavailable", "OS credential encryption is unavailable");
    }
    const data = this.load();
    const existing = data.credentials[ref];
    const now = this.now();
    data.credentials[ref] = {
      ref,
      label: cleanLabel,
      envelope,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.persist(data);
    return {
      ref,
      label: cleanLabel,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
  }

  /** 取明文：仅供主进程凭据使用协议在 `prepare` 阶段调用。 */
  get(ref: string): string {
    const record = this.load().credentials[ref];
    if (!record) throw new VaultError("credential_missing");
    if (!isValueEncrypted(record.envelope)) {
      throw new VaultError("credential_corrupt", "stored credential is not an encrypted envelope");
    }
    const plaintext = decryptToken(record.envelope);
    if (!plaintext) throw new VaultError("credential_unreadable");
    return plaintext;
  }

  remove(ref: string): boolean {
    const data = this.load();
    if (!Object.prototype.hasOwnProperty.call(data.credentials, ref)) return false;
    delete data.credentials[ref];
    this.persist(data);
    return true;
  }
}
