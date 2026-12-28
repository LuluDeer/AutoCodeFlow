import {
  REDACTED_SECRET_MARKER,
  RuntimeSecretScrubber,
} from "./runtime-secret-scrubber.util";

describe("RuntimeSecretScrubber", () => {
  it("擦除明文、URL 编码、form 编码与 Base64 变体（含上游回显 URL/Header/Bearer）", () => {
    const secret = "tok/abc+def=123 456";
    const scrubber = new RuntimeSecretScrubber().remember(secret);

    const urlEncoded = encodeURIComponent(secret);
    const formEncoded = urlEncoded.replace(/%20/g, "+");
    const b64 = Buffer.from(secret, "utf8").toString("base64");

    const raw = [
      `GET https://api.example.com/v1?sig=${urlEncoded}&form=${formEncoded}`,
      `Authorization: Bearer ${secret}`,
      `X-Encoded: ${b64}`,
    ].join("\n");

    const out = scrubber.scrub(raw);
    expect(out).not.toContain(secret);
    expect(out).not.toContain(urlEncoded);
    expect(out).not.toContain(formEncoded);
    expect(out).not.toContain(b64);
    expect(out).toContain(`sig=${REDACTED_SECRET_MARKER}`);
    expect(out).toContain(`form=${REDACTED_SECRET_MARKER}`);
    expect(out).toContain(`Authorization: Bearer ${REDACTED_SECRET_MARKER}`);
    expect(out).toContain(`X-Encoded: ${REDACTED_SECRET_MARKER}`);
  });

  it("长串优先替换，避免短串先命中导致长机密残片泄露", () => {
    const shortSecret = "secret-part";
    const longSecret = "secret-part-extended-9988";
    const scrubber = new RuntimeSecretScrubber()
      .remember(shortSecret)
      .remember(longSecret);

    const out = scrubber.scrub(`leaked=${longSecret} and ${shortSecret}`);
    expect(out).toBe(
      `leaked=${REDACTED_SECRET_MARKER} and ${REDACTED_SECRET_MARKER}`,
    );
    expect(out).not.toContain("extended-9988");
  });

  it("忽略长度 < 6 的短串，防止误伤普通文本", () => {
    const scrubber = new RuntimeSecretScrubber()
      .remember("abc")
      .remember("12345")
      .remember("   xy   ")
      .remember(null)
      .remember(undefined);

    expect(scrubber.size).toBe(0);
    expect(scrubber.scrub("error abc code 12345 xy")).toBe(
      "error abc code 12345 xy",
    );
  });

  it("联合 sanitizeSecrets 擦除未登记的静态凭据形态", () => {
    const scrubber = new RuntimeSecretScrubber().remember("dynamic-secret-99");
    const input =
      "dynamic-secret-99 | apiKey=sk-live-abc12345 | postgres://app:myPass99@db:5432/app | Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig12345678";

    const out = scrubber.scrub(input);
    expect(out).not.toContain("dynamic-secret-99");
    expect(out).not.toContain("sk-live-abc12345");
    expect(out).not.toContain("myPass99");
    expect(out).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(out).toContain(REDACTED_SECRET_MARKER);
    expect(out).toContain("[REDACTED]");
  });

  it("豁免纯数字计数键（tokens / token_count 等），但不豁免凭据键或已登记数字机密", () => {
    const scrubber = new RuntimeSecretScrubber().remember("98765432");
    const input =
      '{"tokens": 512, "token_count": 42, "prompt_tokens": 120, "token": "my-real-token"} TOKEN_COUNT=18 TOKENS=99 tokens=123456 token=654321 tokens=98765432 tokens=123abc';

    const out = scrubber.scrub(input);
    // 纯数字计数键原样保留
    expect(out).toContain('"tokens": 512');
    expect(out).toContain('"token_count": 42');
    expect(out).toContain('"prompt_tokens": 120');
    expect(out).toContain("TOKEN_COUNT=18");
    expect(out).toContain("TOKENS=99");
    expect(out).toContain("tokens=123456");
    // 单数 token / 非数字值 / 已显式登记的数字机密仍被严格擦除
    expect(out).not.toContain("my-real-token");
    expect(out).not.toContain("654321");
    expect(out).not.toContain("98765432");
    expect(out).not.toContain("123abc");
    expect(out).toContain(`tokens=${REDACTED_SECRET_MARKER}`);
  });

  it("先擦除后按 maxLength 截断，且二次擦除 100% 幂等", () => {
    const secret = "very-sensitive-oauth-refresh-token-xyz";
    const scrubber = new RuntimeSecretScrubber().remember(secret);
    const input = `upstream error: ${secret} (tokens=256)`;

    const once = scrubber.scrub(input);
    const twice = scrubber.scrub(once);
    expect(twice).toBe(once);

    const truncated = scrubber.scrub(input, { maxLength: 30 });
    expect(truncated.length).toBeLessThanOrEqual(30);
    expect(truncated).not.toContain("very-sensitive");
  });
});
