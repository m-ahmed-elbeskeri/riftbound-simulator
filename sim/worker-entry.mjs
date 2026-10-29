// Worker threads do not inherit the tsx loader on every platform (Windows,
// among them), so register it here before loading the TypeScript worker.
import { register } from "tsx/esm/api";

register();
await import("./worker.ts");
