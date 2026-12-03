# Evidence

## Shared hub release recovery-v2

[Deployment verification](shared-recovery-v2-deployment.json) records all five receipts, both contract links, and the observed reserve and debt on each chain. The two-hour idle interval starts at the Lasna link receipt. Keep every payer inactive until its end. Refresh the report from the project root:

    python scripts/verify-shared-deployment.py --output evidence/shared-recovery-v2-deployment.json

The first two hours used 0.157931 lREACT, or 0.0789655 lREACT per hour. [Three-wallet live run](shared-recovery-v2-auto-matrix.json) records a late payout of 30 TEST and zero for the cancelled service, a skipped expired period with all 100 TEST retained, and an on-time payout of 30 TEST to the third wallet. These runs use payer pause and resume to control timing.

## Callback funding outage

The isolated `outage-v2` hub uses the same contract builds. During the on-time window, real Lasna requests were emitted while the Base callback proxy had outstanding debt and the vault retained all 100 TEST. Replaying the real request against the historical Base block returns `InDebt`. A different test wallet restored the reserve using `depositTo`. The next successful Reactive callback paid 30 TEST as catch-up, leaving 70 TEST in escrow. The payer's Base nonce stayed at 5 from setup through payout. [Live run](shared-outage-v2.json) · [Independent RPC verification](shared-outage-v2-verification.json)

    python scripts/verify-shared-outage.py

After the idle interval, run `scripts/run-shared-smoke.ps1` in an interactive PowerShell window with the operator keystore. It records claim and schedule configuration, waits for an automatic payout of 30 TEST for the first slot, and prompts for cancellation to release capacity. Inspect any partial journal before retrying. This smoke check exercises activation and payout. The interruption, expiry and second-wallet trials each require their own receipts.

## Historical single-wallet release

The testnet recovery settled 30 TEST to the family, 0 TEST to the canceled service and left 70 TEST in the vault at Base Sepolia block 64872467. These balances matched at block 64872567. The paid catch-up slot was 30. The recorded run resumed later than the two-period rehearsal, so this run demonstrates recovery after a longer interruption. The family schedule remained active and a subsequent on-time payment reduced the vault balance. [Recorded receipts](loops.json) · [Subsequent payment](https://sepolia.basescan.org/tx/0x01366ab678e477d38e41e317d1ee528e145d753ed92e225dab38dbe8da4c9649)

Save verified receipts as evidence/loops.json. Use origin for the Lasna Cron10 transaction, reaction for the associated Lasna reactive transaction and callback for the Base Sepolia recovery. Set cancel to the Base Sepolia service cancellation. Include vault, token, family and service as addresses, and beforeBlock as the decimal Base block number after cancellation and before delivery. If the same version and slot were actually delivered again, include repeatedCallback. Otherwise provide afterBlock, a later Base block captured after observing the next Lasna tick, and leave repeatedCallback empty. Verify trigger-to-delivery linkage in Reactscan.

With Python and PyCryptodome available, run:

    python scripts/verify-evidence.py evidence/loops.json

The verifier checks the cancellation, destination proxy, family catch-up, token transfer and three balances across those blocks. When repeatedCallback is present it checks that the replay emitted no additional payment or transfer. The local recovery test also executes an explicit replay through a simulated proxy.
# Reproduce the late-recovery comparison

From the project directory, build the contracts and deploy an isolated hub with zero callback reserves:

```powershell
forge build
./scripts/deploy-shared-testnet.ps1 -Release outage-late-v2 -OutageTrial
node web/run-testnet-outage.mjs after-expiry
python scripts/verify-shared-outage.py after-expiry
```

The deployment prompts for the funded Foundry operator. The runner uses the existing local test wallets and waits until the first period's 480-second catch-up window closes before its test operator clears the callback debt. It checks for a proxy-delivered expiry event for period zero, one 30 TEST payment for period one, and an unchanged payer nonce through settlement. It writes `shared-outage-late-v2.json` and cancels active test schedules on exit. A passing record requires a completed testnet run.

The [first attempt](shared-outage-late-v2-interrupted.json) recorded six callback requests, positive Base proxy debt and 100 TEST still in escrow after the deadline. Lasna reserves were exhausted and the runner stopped before repair. The test schedule was cancelled after that observation. To retry on the same deployment with a fresh payer, run `./scripts/retry-late-outage.ps1`. Add `-RequestTestnetFunds` to allow a signed request for 1 lREACT in exchange for 0.01 Base Sepolia ETH if the operator balance is too low. The retry requires at least 1.2 lREACT of scheduler reserves at setup.

