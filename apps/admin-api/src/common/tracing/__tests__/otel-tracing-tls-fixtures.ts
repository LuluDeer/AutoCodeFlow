/**
 * R36 platform-otlp-tls 测试夹具：用本机 openssl 在临时目录生成自签 CA /
 * server 证书（SAN=IP:127.0.0.1）/ client 证书。测试结束必须 cleanup() 删目录。
 *
 * 证书/私钥只存在于临时目录与内存，测试断言/告警绝不打印 PEM 内容。
 */
import { execFileSync } from "child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

export interface TlsFixture {
  dir: string;
  caCertPath: string;
  serverCertPath: string;
  serverKeyPath: string;
  clientCertPath: string;
  clientKeyPath: string;
  caCert: string;
  serverCert: string;
  serverKey: string;
  clientCert: string;
  clientKey: string;
  cleanup(): void;
}

export function opensslAvailable(): boolean {
  try {
    execFileSync("openssl", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function runOpenssl(dir: string, args: string[]): void {
  execFileSync("openssl", args, { cwd: dir, stdio: "ignore" });
}

export function createTlsFixture(): TlsFixture {
  const dir = mkdtempSync(join(tmpdir(), "acf-otlp-tls-"));
  const path = (name: string): string => join(dir, name);
  try {
    runOpenssl(dir, [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      "ca.key",
      "-out",
      "ca.crt",
      "-days",
      "2",
      "-subj",
      "/CN=AutoFlow OTLP Test CA",
      "-addext",
      "basicConstraints=critical,CA:TRUE",
      "-addext",
      "keyUsage=critical,keyCertSign,cRLSign",
    ]);

    runOpenssl(dir, [
      "req",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      "server.key",
      "-out",
      "server.csr",
      "-subj",
      "/CN=127.0.0.1",
    ]);
    writeFileSync(
      path("server.ext"),
      "subjectAltName=IP:127.0.0.1\n" +
        "extendedKeyUsage=serverAuth\n" +
        "basicConstraints=CA:FALSE\n" +
        "keyUsage=digitalSignature,keyEncipherment\n",
    );
    runOpenssl(dir, [
      "x509",
      "-req",
      "-in",
      "server.csr",
      "-CA",
      "ca.crt",
      "-CAkey",
      "ca.key",
      "-CAcreateserial",
      "-out",
      "server.crt",
      "-days",
      "2",
      "-extfile",
      "server.ext",
    ]);

    runOpenssl(dir, [
      "req",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      "client.key",
      "-out",
      "client.csr",
      "-subj",
      "/CN=otlp-client",
    ]);
    writeFileSync(
      path("client.ext"),
      "extendedKeyUsage=clientAuth\n" +
        "basicConstraints=CA:FALSE\n" +
        "keyUsage=digitalSignature,keyEncipherment\n",
    );
    runOpenssl(dir, [
      "x509",
      "-req",
      "-in",
      "client.csr",
      "-CA",
      "ca.crt",
      "-CAkey",
      "ca.key",
      "-CAcreateserial",
      "-out",
      "client.crt",
      "-days",
      "2",
      "-extfile",
      "client.ext",
    ]);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }

  const read = (name: string): string => readFileSync(path(name), "utf8");
  return {
    dir,
    caCertPath: path("ca.crt"),
    serverCertPath: path("server.crt"),
    serverKeyPath: path("server.key"),
    clientCertPath: path("client.crt"),
    clientKeyPath: path("client.key"),
    caCert: read("ca.crt"),
    serverCert: read("server.crt"),
    serverKey: read("server.key"),
    clientCert: read("client.crt"),
    clientKey: read("client.key"),
    cleanup(): void {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
