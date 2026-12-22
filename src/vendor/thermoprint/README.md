# thermoprint (vendored)

The Bluetooth printing core of [thermoprint](https://github.com/tomLadder/thermoprint) by tomLadder,
copied at commit `51967b7bdf6ddfe6e64db6456fad86bf39276e9a` because it is not published to npm.

- **Licence:** MIT. The project's README and `packages/core/package.json` both state MIT, but its repository
  had no LICENSE file on 22/12/2026, so `LICENSE` here is the standard MIT text with a general attribution.
- **Kept:** the P15 profile, the L11 protocol, flow control, the image pipeline and the Web Bluetooth connection.
- **Changed:** `.js` import suffixes removed; the two registries cut down to the P15 and L11; the device
  chooser is in `src/lib/label-printer.ts` instead of the original transport class.
