# Moving an existing local agent

This is a controller prototype for a signed desktop application. It exposes
no UI, CLI, plugin, renderer or network endpoint. Do not use it with a live
identity. The tests pass signed events directly between two pairing sessions.

## Scope

The same person on two computers wants one existing agent to answer from
the new computer. A move keeps the same owner, agent public key, original
owner signature and home community. The usual creation path generates a
fresh key and intentionally creates an independent identity.

Use [NIP-AB custom pairing](https://github.com/block/buzz/blob/main/docs/nips/NIP-AB.md#custom-payloads).
The [remote-agent payload](https://github.com/block/buzz/blob/main/docs/nips/NIP-AB.md#remote-agent-payload)
requires creating keys after confirmation. An existing key cannot meet that
rule. This prototype uses an application-specific custom payload with a
4,096-byte limit. The signed apps must each verify the selected identity,
community and owner, display the agent and require the user to compare
the short authentication string. The QR code contains pairing information.
The agent secret travels inside the encrypted pairing event. An inner
owner-encrypted envelope binds it to the same account and pairing source.
The owner's private key stays on its own device.

The controller refuses multiple memberships, unfinished rows, protection
bindings, protection upgrades, destination defaults that would add protection,
and an existing registration or credential at the destination. It takes both
development and packaged hosting locks. Before releasing a payload it removes
the local registration and saves a pending record with the original row and
pairing source, without the private key. The dormant credential stays in its
original secure store. The receiving controller verifies the key and
[NIP-OA authorization](https://github.com/block/buzz/blob/main/docs/nips/NIP-OA.md),
saves and reads back the credential, writes the registration, and only then
returns a completion event. The old host must authenticate that session's
completion and finish its own cleanup before removing its old credential.

No channel or archive request is made. [NIP-AE memory](https://github.com/block/buzz/blob/main/docs/nips/NIP-AE.md#reading)
can be read again from the same accessible relays. This does not migrate
relay data, local workspaces, runtime sessions, provider credentials,
settings, grants, timers or teams. A community may require fresh authorization.

## Required before exposing this to users

- Integrate in the signed desktop host. Keep native credentials inside that
  trust boundary. Stop all activity, fence sign-out, exclude legacy imports
  and other controllers, and invalidate cached signers. The host must handle
  local grants and environment cleanup idempotently. Never call relay Delete.
- Persist the host's transfer state across restart and sign-out. Reconcile
  an interrupted destination write after credential creation, preserve a
  pending source through any wipe that keeps agents, and protect local
  settings when a registration disappears. Include both stores in erase.
- A missing completion is ambiguous. Leave the source dormant. Never
  automatically resend, create another identity or restart the old runner.
  Provide owner-reviewed recovery after checking the other device. Handle
  failed cleanup after session expiry and lost acknowledgments. A dormant
  credential is still a key. NIP-AB cannot revoke independent copies.
- Test two signed desktop installations and an actual relay with a disposable
  identity. Verify one reply to an existing mention, preserved membership,
  a readable pre-move memory and no revival after restarting both machines.
