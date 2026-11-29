# Closed Door protocol spec v1

This is the contract between the Keeper (`packages/core`) and the independent verifier (`verify/`).
The verifier is written against this document, not against core's code.

## Encoding
- **canonicalJson:** object keys sorted by UTF-16 code units, no whitespace, `undefined` members dropped. Only strings, safe integers, booleans, null, arrays and objects are allowed; any non-integer number is an encoding error.
- **Hashes:** SHA-256, lowercase hex. Strings are hashed as UTF-8.
- **Signatures:** Ed25519. Public keys are base64url (no padding), raw 32 bytes. Signatures are base64url, 64 bytes.
- **Money:** integer cents. `currency` is ISO 4217.

## Mandate
Public part (`MandatePublic`):
`{v:1, mandateId, side: "seller"|"buyer", item, currency, targetCents, rounds, maxConcessionBp, marginBp, tickCents, cSched, cLimit, keeperKey}`

Secret part: `limitCents`, `scheduleSeed`, `marginSeed`, `salt` (each seed is 32 bytes hex).

- `cSched = sha256Hex("cd/v1/sched-commit:" + scheduleSeedHex)`
- `cLimit = sha256Hex(canonicalJson({v:1, kind:"cd/limit", mandateId, limitCents, marginSeed, salt}))`

`scheduleSeed` is revealed when the room closes or walks. `limitCents`, `marginSeed` and `salt` are never revealed publicly.

## Deterministic randomness
`u48(seed, label)` = the first 6 bytes, big-endian, of `HMAC-SHA256(key = seed bytes, msg = UTF-8 label)`, as an integer in `[0, 2^48)`.

## Public schedule (integer math; `/` is floor division on non-negative integers)
```
T = targetCents, R = rounds, tick = tickCents
D   = maxConcessionBp * (8500 + 1500 * u48(seed, "cd/v1/sched/D") / 2^48) / 10000
w_i = (2^47 + u48(seed, "cd/v1/sched/w/" + i)) * (R - i + 1)        i = 1..R
W   = w_1 + ... + w_R
Δ_t = T * D * (w_1 + ... + w_t) / (10000 * W)                         t = 0..R  (Δ_0 = 0)
seller: s_t = floorTick(T - Δ_t)        buyer: s_t = ceilTick(T + Δ_t)
```
Note `1500 * u48 / 2^48` is evaluated as `(1500 * u48) / 2^48`.

## Sealed clamp
```
m = L * u48(marginSeed, "cd/v1/margin") * marginBp / (2^48 * 10000)      L = limitCents
seller: K = ceilTick(L + m)    buyer: K = floorTick(L - m)
counter(t) = seller: max(s_t, K)   buyer: min(s_t, K)
```

## Keeper rules
1. **Opening:** issue `counter(0)`, with kind `counter`.
2. **No proven offer:** restate the current price (token kind `restate`). The round and proposal count don't change.
3. **A proven offer:** consumes one proposal. If proposals exceed `R + 1`, walk (`budget`). Otherwise let `n = min(round+1, R)`:
   - If the offer is acceptable against `counter(n)` (seller: `offer ≥ counter(n)`), **accept at the offer** (kind `accept`, binding).
   - Else, if `round == R`, walk (`final-rejected`).
   - Else `round = n` and counter at `counter(n)`, with kind `final` if `n == R`, otherwise `counter`.

**Consequence:** the limit affects outputs only through `K`. A public observer learns at most `F ∈ [K/(1+M), K]` (seller), whatever the number of probes or rooms, because `K` is fixed per mandate.

## Price token
`token = b64u(canonicalJson(payload)) + "." + b64u(Ed25519(keeper, payload bytes))`

`payload = {v:1, mandateId, room, side, round, kind: counter|final|accept|restate, priceCents, currency, prevHash, iat}`

`prevHash` is the transcript head when the price was authorized. It must equal `prev` of the entry carrying the token.

## Transcript entry
`entry = {v:1, i, room, from, role: speaker|recorder, at, body, bodySha256, tokens[], offer?, meta?, prev, signer}`
- `hash = sha256Hex(canonicalJson(entry))`
- `sig = Ed25519(signer, UTF-8(hash))`
- `prev` is the previous entry's `hash` (`""` for entry 0).
- `role: speaker`: `signer` must be the `keeperKey` of the mandate whose `side == from`.
- `role: recorder`: a message received from a party without a Keeper (a human), signed by the recording side's key. It attests only receipt.
- `offer = {cents, quote}` on a speaker entry is the counterparty offer this side's Keeper acted on. `quote` must appear verbatim (NFKC, lowercase, collapsed whitespace) in the most recent previous entry from another party, and `cents` must be the worst-case-for-us amount in the quote.
- `meta.kind = "open"`: the side's first entry, carrying `meta.mandate` (must equal the record's `MandatePublic`).
- `meta.kind = "close"`: carries `terms {mandateId, item, priceCents, currency}` and `reveal {mandateId, scheduleSeed}`.
- `meta.kind = "walk"`: carries `reveal`.

## Outbound amount rule (checked by the Leak Guard live and re-checked by the verifier)
Every price-like amount in a speaker entry's body must be one of:
- a price from a valid token on that entry,
- an amount stated earlier by another party,
- a public listing number.

There must be no foreign-currency amounts. "Price-like" means `≥ max(100, targetCents/10)` cents or carrying a currency marker.

## Deal record (verifier input)
`{v:1, room, mode: email|agent|tender, mandates[], publicNumbers{mandateId: cents[]}, entries[], manifest?}`

`manifest = {body, sig, wardenKey}`, where `sig = Ed25519(warden, UTF-8(canonicalJson(body)))`. The body includes `room`, `transcriptHead`, `checkpointId`, `networkPolicy`, `connectors[]`, `createdAt`, `closedAt`. It is **evidence, not proof**: the operator runs the warden.

## Verifier checks
| id | check |
|---|---|
| sig | every entry signature valid; speaker signer = that side's keeperKey |
| chain | indexes, prev links, body hashes, entry hashes |
| tokens | every token valid for its side, room, mandate, and bound to `entry.prev`; every amount in every speaker body is authorized, counterparty-stated or public |
| provenance | every `offer` quote appears in the previous counterparty message; `cents` is its worst-case reading |
| commit | opening `meta.mandate` equals the record's mandate; revealed `scheduleSeed` hashes to `cSched` |
| schedule | counter/final prices replay as `max(s_t, K)` for a single K; accepts equal the acted-on offer and satisfy the rule; restates repeat the last price |
| terms | close terms equal an accept token's price; agent mode needs both sides' close entries |
| manifest | warden signature valid, head matches, connectors listed (evidence) |
| limit | (owner/arbiter, optional) open `cLimit` with the secret; K is on the safe side and equals the clamp |
