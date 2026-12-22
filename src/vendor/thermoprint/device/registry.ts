// Adapted from thermoprint (MIT), see src/vendor/thermoprint/README.md
import type { DeviceProfile } from "./types";
import { p15Profile } from "./profiles/p15";

const devices: DeviceProfile[] = [p15Profile];

export function findDeviceByName(name: string): DeviceProfile | null {
  return devices.find((d) => d.namePrefixes.some((prefix) => name.startsWith(prefix))) ?? null;
}
