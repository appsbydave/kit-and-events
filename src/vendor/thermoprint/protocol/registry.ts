// Adapted from thermoprint (MIT), see src/vendor/thermoprint/README.md
import type { PrinterProtocol } from "./types";
import { L11Protocol } from "./l11/protocol";
import { ThermoprintError, ErrorCode } from "../errors";

export function getProtocol(id: string): PrinterProtocol {
  if (id === "l11") return new L11Protocol();
  throw new ThermoprintError(ErrorCode.UNKNOWN_PROTOCOL, `Unknown protocol: ${id}`);
}
