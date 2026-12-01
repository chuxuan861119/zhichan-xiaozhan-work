import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { win32 } from "node:path";

/** Start the official assisted installer after the parent releases its app and library handles. */
export async function launchWindowsUpdate(installer: string) {
  if (process.platform !== "win32") throw new Error("Windows installer requires Windows");
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !win32.isAbsolute(systemRoot))
    throw new Error("Missing Windows system directory");

  // App-owned downloads do not get the mark normally applied by the web browser.
  await writeFile(`${installer}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n");
  const encodedPath = Buffer.from(installer, "utf16le").toString("base64");
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$installer = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encodedPath}'))`,
    `$parent = Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue`,
    "if ($null -ne $parent -and -not $parent.WaitForExit(60000)) { exit 1 }",
    "Start-Process -FilePath $installer -ArgumentList '--updated'",
  ].join("\r\n");
  const child = spawn(
    win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    { detached: true, windowsHide: true, stdio: "ignore" },
  );
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
