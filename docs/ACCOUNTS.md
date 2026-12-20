# Accounts (Day 6 design, built on Day 24)

Phi is single-person and local-first. In Week 1 an "account" is the device's own identity, an
Ed25519 key made on first run (see [PERMISSIONS.md](PERMISSIONS.md)). No password is created or
stored. This page designs the **optional** account on the Phi Relay that Day 24 sync needs, so
that nothing built before then has to change.

## Goals

1. Sync between the person's devices without the relay ever reading their data (Day 2: "the relay
   stores and forwards encrypted op batches").
2. No passwords: devices prove who they are by signing with keys that never leave them.
3. Phi keeps working with no account at all. Turning sync on is a choice.

## Pieces

| Thing | Where it lives | What the relay sees |
|---|---|---|
| Device key (Ed25519, Day 6) | Each device's key store | The public key |
| Account key (Ed25519) | Made on the first device when sync is turned on; kept like the device key | The public key; the account id is its SHA-256 |
| Device certificate | `{ accountId, deviceId, devicePublicKey, addedAt }` signed by the account key | All of it (public) |
| Data key (for sync batches) | Shared only between the person's devices, wrapped per device | Nothing usable: only wrapped copies |
| Recovery code | Printed or saved by the person | Nothing |

## Flows

- **Turn sync on (first device).** Make the account key, sign this device's certificate, register
  `{ account public key, certificate }` with the relay. The relay checks the signature and stores
  both.
- **Talk to the relay.** Each request carries `{ deviceId, timestamp, nonce }` signed by the device
  key. The relay checks it against a stored certificate and rejects old timestamps and reused
  nonces. No bearer token sits on the device to be stolen.
- **Add a device.** The new device shows a pairing code (QR or short words) holding its public key.
  An existing device signs a certificate for it with the account key and hands it the wrapped data
  key. The relay only ever sees the certificate.
- **Remove a device.** An existing device asks the relay to drop that certificate and makes a new
  data key for the devices that remain, so the removed device cannot read new batches.
- **Lost every device.** The recovery code restores the account key. Without it the person starts
  a new account; nothing on the relay can be read anyway.

## Decided later

- Exact encryption of sync batches and the wrapping of the data key: Day 23 (security review) and
  Day 24 (sync).
- Recovery code format (for example a word list): Day 24.
- Relay rate limits and abuse controls: Day 23.

## What Day 6 built toward it

- The device key, made on first run, with signing and verification (`identity/device.ts`).
- Its public key and id stored in `meta`, so a future relay registration needs no migration.
- The person-only `identity` method, so the shell can show it in Settings.
