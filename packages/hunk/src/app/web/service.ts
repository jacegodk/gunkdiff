import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const SERVICE_NAME = "gunk-web.service";

/** Return the systemd user unit directory, honoring XDG_CONFIG_HOME. */
function userUnitDirectory() {
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "systemd", "user");
}

/**
 * Return the command that runs this gunk: the binary itself when compiled, else bun plus the
 * source entry, so a source checkout can install the service too.
 */
function currentGunkCommand() {
  return Bun.main.startsWith("/$bunfs/") ? [process.execPath] : [process.execPath, Bun.main];
}

/**
 * The variables `gunk web start` copies from the shell into the service: PATH finds the editor,
 * the terminal and `claude`; the rest pick the editor and terminal `e` opens.
 */
const PASSED_ENV = ["PATH", "EDITOR", "VISUAL", "GUNK_WEB_TERMINAL"] as const;

/** Quote one value for a systemd unit line; `%` is a unit specifier, so it doubles. */
function unitQuote(value: string) {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%")}"`;
}

/**
 * Build the unit text that runs `gunk web --port <port>` and restarts it after a crash. `env`
 * gives the PASSED_ENV values to copy; unset ones are left out.
 */
export function webServiceUnit(
  command: readonly string[],
  port: number,
  env: Record<string, string | undefined> = {},
) {
  const execStart = [...command, "web", "--port", String(port)].map(unitQuote).join(" ");
  const environment = PASSED_ENV.filter((name) => env[name]).map(
    (name) => `Environment=${unitQuote(`${name}=${env[name]}`)}`,
  );
  return [
    "[Unit]",
    `Description=gunk browser diff viewer on 127.0.0.1:${port}`,
    "",
    "[Service]",
    `ExecStart=${execStart}`,
    ...environment,
    "Restart=on-failure",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

/** Run one `systemctl --user` command; throw its stderr when it fails or systemctl is missing. */
async function systemctl(...args: string[]) {
  let child;
  try {
    child = Bun.spawn(["systemctl", "--user", ...args], { stdout: "ignore", stderr: "pipe" });
  } catch {
    throw new Error("gunk web start needs systemd (systemctl --user), which this system lacks.");
  }
  const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  if (exitCode !== 0) {
    throw new Error(`systemctl --user ${args.join(" ")} failed: ${stderr.trim()}`);
  }
}

/**
 * gunk: install `gunk web` as a systemd user service and (re)start it. Writing the unit again
 * and restarting lets a newly installed gunk binary or a new port take over.
 */
export async function startWebService(port: number) {
  const directory = userUnitDirectory();
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, SERVICE_NAME),
    webServiceUnit(currentGunkCommand(), port, process.env),
  );
  await systemctl("daemon-reload");
  await systemctl("enable", SERVICE_NAME);
  await systemctl("restart", SERVICE_NAME);
  return `gunk web runs as ${SERVICE_NAME}: http://127.0.0.1:${port}/?repo=<worktree>&args=diff+<base>+HEAD\n`;
}

/**
 * gunk: stop the `gunk web` service and remove its unit. The unit goes even when systemctl
 * fails, so a later `start` begins clean; that failure is still reported.
 */
export async function stopWebService() {
  const unitPath = join(userUnitDirectory(), SERVICE_NAME);
  if (!existsSync(unitPath)) return `gunk web is not installed as a service.\n`;
  let failure: unknown;
  try {
    await systemctl("disable", "--now", SERVICE_NAME);
  } catch (error) {
    failure = error;
  }
  await rm(unitPath, { force: true });
  await systemctl("daemon-reload").catch(() => {});
  if (failure) throw failure;
  return `gunk web stopped; ${SERVICE_NAME} removed.\n`;
}
