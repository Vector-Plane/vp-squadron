// Runs inside the sandbox, whose only network is its own loopback. It gives the
// agent a proxy address and passes the bytes to the socket of Squadron. The
// agent can stop or replace it: every rule is enforced on the other side.
import { spawn } from "node:child_process";
import { connect, createServer } from "node:net";
import { constants } from "node:os";
import { pipeline } from "node:stream";

const [path = "", port, command = "", ...args] = process.argv.slice(2);
const server = createServer({ allowHalfOpen: true }, (inner) => {
  const outer = connect({ path, allowHalfOpen: true });
  pipeline(inner, outer, () => {});
  pipeline(outer, inner, () => {});
});
server.listen(Number(port), "127.0.0.1", () => {
  const child = spawn(command, args, { stdio: "inherit" });
  child.once("error", () => process.exit(127));
  child.once("exit", (code, signal) =>
    process.exit(code ?? 128 + constants.signals[signal!]),
  );
});
