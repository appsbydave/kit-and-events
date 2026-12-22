// Adapted from thermoprint (MIT), see src/vendor/thermoprint/README.md
import type { BleCharacteristic, BleConnection, BleService } from "./types";

/** Expand a short UUID to full 128-bit form for Web Bluetooth */
function expandUuid(uuid: string): string {
  const stripped = uuid.replace(/-/g, "").toLowerCase();
  if (stripped.length === 4) {
    return `0000${stripped}-0000-1000-8000-00805f9b34fb`;
  }
  if (stripped.length === 32) {
    return `${stripped.slice(0, 8)}-${stripped.slice(8, 12)}-${stripped.slice(12, 16)}-${stripped.slice(16, 20)}-${stripped.slice(20)}`;
  }
  return uuid.toLowerCase();
}

class WebBluetoothCharacteristic implements BleCharacteristic {
  private listener: ((data: Uint8Array) => void) | null = null;
  private handler: ((e: Event) => void) | null = null;

  constructor(
    private readonly char: BluetoothRemoteGATTCharacteristic,
  ) {}

  async write(data: Uint8Array, withoutResponse: boolean): Promise<void> {
    const buffer = new Uint8Array(data).buffer as ArrayBuffer;
    if (withoutResponse) {
      await this.char.writeValueWithoutResponse(buffer);
    } else {
      await this.char.writeValueWithResponse(buffer);
    }
  }

  async subscribe(listener: (data: Uint8Array) => void): Promise<void> {
    this.listener = listener;
    this.handler = (e: Event) => {
      const target = e.target as BluetoothRemoteGATTCharacteristic;
      if (target.value) {
        this.listener?.(new Uint8Array(target.value.buffer));
      }
    };
    this.char.addEventListener("characteristicvaluechanged", this.handler);
    await this.char.startNotifications();
  }

  async unsubscribe(): Promise<void> {
    await this.char.stopNotifications();
    if (this.handler) {
      this.char.removeEventListener("characteristicvaluechanged", this.handler);
    }
    this.listener = null;
    this.handler = null;
  }
}

class WebBluetoothService implements BleService {
  constructor(
    private readonly service: BluetoothRemoteGATTService,
  ) {}

  async getCharacteristic(uuid: string): Promise<BleCharacteristic | null> {
    try {
      const char = await this.service.getCharacteristic(expandUuid(uuid));
      return new WebBluetoothCharacteristic(char);
    } catch {
      return null;
    }
  }
}

export class WebBluetoothConnection implements BleConnection {
  private connected = true;
  private disconnectCallback: (() => void) | null = null;

  constructor(private readonly device: BluetoothDevice) {
    device.addEventListener("gattserverdisconnected", () => {
      this.connected = false;
      this.disconnectCallback?.();
    });
  }

  onDisconnect(callback: () => void): void {
    this.disconnectCallback = callback;
  }

  async discoverService(uuid: string): Promise<BleService | null> {
    try {
      const server = this.device.gatt;
      if (!server) return null;
      const service = await server.getPrimaryService(expandUuid(uuid));
      return new WebBluetoothService(service);
    } catch {
      return null;
    }
  }

  async disconnect(): Promise<void> {
    if (this.connected) {
      this.device.gatt?.disconnect();
      this.connected = false;
    }
  }

  get isConnected(): boolean {
    return this.connected;
  }
}
