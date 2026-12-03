# CatchUp Pay

CatchUp Pay recovers missed household payments after an automation outage. Before setting a schedule, the payer chooses which overdue payments can be made up and how much they can cost. When Reactive resumes, the vault checks the current policy and settles eligible payments. The family payment can be made up once. A canceled service receives zero, even if an old callback arrives later. [Reviewer guide](SUBMISSION.md)

[Open the app](https://catchup-pay.vercel.app/) · [Compare recovery receipts](https://catchup-pay.vercel.app/#proof) · [Watch the shared testnet demo](https://catchup-pay.vercel.app/catchup-pay-demo.mp4)

## Shared testnet app

The Live tab is a Base Sepolia dApp. Connect an Ethereum wallet with Base Sepolia ETH and claim 100 TEST once. Use the schedule presets or enter your own settings, pause or resume your schedules, cancel a plan, and open new payment receipts. The first claim creates your escrow through the shared hub in the same transaction. Each wallet controls its own plans and credits independently.

To use the verified shared deployment, set `VITE_CATCHUP_SHARED_HUB=0xf325bc70017b8de4a0f5f109a7aeea498cac35c7` in `web/.env.local`. Status and receipts use public RPCs. For a new deployment, run `forge build` and `pwsh -NoProfile -File ./scripts/deploy-shared-testnet.ps1 -Release <name>` from this directory. The script uses the funded Foundry `catchup` operator and records receipts in the local broadcast directory. Use `-ActivateWeb` with that release to write the confirmed hub address to `web/.env.local`, then restart Vite.

The shared deployment supports eight active payers. Cancelling both schedules or pausing releases an active slot. The scheduler listens for the next check time, uses Cron10 when there is an active schedule, and keeps a slower Cron1000 fallback for missed updates. The Replay tab shows historical receipts from the original deployment.

The recorded testnet recovery paid 30 TEST to the family and left 70 TEST in the vault. The canceled service received zero. [Lasna scheduler](https://lasna.reactscan.net/address/0x33382eb637607a735b30885600839ab9af6aeb42) · [Base Sepolia vault](https://sepolia.basescan.org/address/0xe7abb05b0f63e050f5c107c499adb429418d09cc) · [Deployment receipts](evidence/deployment.json) · [Recovery receipts](evidence/loops.json)

## Local verification

Install Git, Foundry and Node 22. From this folder in PowerShell:

    powershell -NoProfile -File scripts/install-dependencies.ps1
    forge test -vv
    npm --prefix web ci
    npm --prefix web run build
    npm --prefix web run dev -- --host 127.0.0.1

The web opens with an interactive recovery simulation. Try a reduced catch-up budget, a cancelled service, or recovery after the deadline. The receipt panel queries public testnet receipts and historical balances from the recorded run. With Python and PyCryptodome installed, run the following evidence and policy checks:

    python scripts/verify-evidence.py evidence/loops.json
    python scripts/benchmark-policies.py

## Testnet runbook

Use a funded Foundry keystore on Lasna and Base Sepolia. Set BASE_RPC and LASNA_RPC according to .env.example and double-check both chain IDs. Set CATCHUP_OWNER to the signer on both networks. Set CATCHUP_REACT_FUNDING_WEI and CATCHUP_CALLBACK_FUNDING_WEI to independently chosen fee reserves in base units. Start with a simulation of each command without the broadcast flag.

    forge script script/Deploy.s.sol:Deploy --sig "deployReactive()" --rpc-url $env:LASNA_RPC --account catchup --sender $env:CATCHUP_OWNER --broadcast
    forge script script/Deploy.s.sol:Deploy --sig "deployVault()" --rpc-url $env:BASE_RPC --account catchup --sender $env:CATCHUP_OWNER --broadcast
    forge script script/Deploy.s.sol:Deploy --sig "configure()" --rpc-url $env:LASNA_RPC --account catchup --sender $env:CATCHUP_OWNER --broadcast

Capture CATCHUP_REACTIVE after the first command and CATCHUP_VAULT after the second. After funding, check fee debt and one end-to-end payment on a separate trial deployment before recording the recovery scenario. Use fresh recipient addresses and a fresh demo vault with exactly 100 demo tokens for the recorded scenario.

Set CATCHUP_START to a future Unix timestamp with enough time for both schedules to be observed and for the Lasna pause to confirm. Set CATCHUP_FAMILY and CATCHUP_SERVICE to distinct recipient addresses.

    forge script script/RunScenario.s.sol:RunScenario --sig "arm()" --rpc-url $env:BASE_RPC --account catchup --sender $env:CATCHUP_OWNER --broadcast
    cast send $env:CATCHUP_REACTIVE "pause()" --rpc-url $env:LASNA_RPC --account catchup --from $env:CATCHUP_OWNER
    forge script script/RunScenario.s.sol:RunScenario --sig "cancelService()" --rpc-url $env:BASE_RPC --account catchup --sender $env:CATCHUP_OWNER --broadcast
    cast send $env:CATCHUP_REACTIVE "resume()" --rpc-url $env:LASNA_RPC --account catchup --from $env:CATCHUP_OWNER

Pause the scheduler on Lasna after the plans are registered and before the first due time. Execute cancelService during the pause. Resume after CATCHUP_START + 330 seconds and before CATCHUP_START + 600 seconds. Ensure enough time remains for the next tick and delivery. Record the confirmed Base Sepolia block after cancellation and before resume. Capture the Lasna tick and reaction, then follow the callback to Base Sepolia. Open the vault and the recipients in a second session and read the balances. A live replay is evidence only if the transport actually delivers the same version and slot again. Local simulation covers this invariant even when Lasna suppresses a duplicate.

Expected balances in demo tokens are 70 for the vault, 30 for the family and zero for the service. The canceled plan remains inactive. No additional transfer should occur when the same version and slot are delivered again. [Evidence schema](evidence/README.md)

Run `npm run dev:internal` from `web` and open http://127.0.0.1:4181/ for Testnet Tools. The operator site binds to loopback. The reviewer site's production build is `web/dist`. The optional internal build is `web/internal/dist` and is intended for local preview. Browser setup progress belongs to the origin that saved it, so the new port has its own progress records.

Testnet Tools opens the recorded vault. Connect its owner wallet to create, replace or cancel a schedule. To use a personal wallet, choose **Set up my own vault** and confirm the seven transactions. Setup needs 1.5 lREACT and 0.003 Base Sepolia ETH for reserves, plus deployment and transaction gas. The browser stores setup progress and submitted hashes per account. Configure both schedules in the personal vault after setup. The editor shows the effective deadline before asking the wallet to sign. The fee panel shows fee reserves and debt, and the owner can fund either chain or pause and resume monitoring.

To set a different default vault, copy `web/.env.example` to `web/.env.local` and set `VITE_BASE_SEPOLIA_VAULT`. For browser deployment after Solidity changes, run `forge build` and `python scripts/export-web-contracts.py` before building the frontend. The exported JSON contains contract creation bytecode.

The refill comparison is covered by Foundry. One test refills one second before the deadline and checks that a repeated callback still pays 30 TEST total. The other refills at the deadline and checks that the expired slot stays unpaid. The recorded testnet evidence in `evidence/loops.json` is the separate pause, cancel and recovery scenario.

New scheduler deployments use Cron100 after Lasna has observed both schedules inactive. Plan events remain subscribed. An active plan switches back to Cron10, and periodic snapshots can repair a missed plan event. Resume starts with Cron10 and requests a snapshot. This reduces scheduled idle wakeups by a factor of ten in block terms. [Reactive cron intervals](https://dev.reactive.network/reactive-contracts#subscribing-to-cron-events)

Run `python scripts/measure-idle-cron.py` to reproduce the historical sample of consecutive Cron10 reactions from the recorded deployment. These reserve changes measure the old cadence. Measure the new deployment separately to compare actual reserve use.

To collect the live refill comparison, set up a personal vault with the current browser deployment, keep both schedules inactive, and use a distinct recipient. On Windows, run the preflight and then the signed run using the same vault, recipient and account.

```powershell
.\scripts\run-refill-proof.ps1 -Vault <vault> -Recipient <recipient> -Account catchup -PreflightOnly
.\scripts\run-refill-proof.ps1 -Vault <vault> -Recipient <recipient> -Account catchup
```

The runner withdraws the initial test token balance to the owner, starts an empty schedule and waits before prompting for a 30-token refill. It repeats the process with a new plan version and a refill after the deadline. Confirm each prompt promptly. The journal under `broadcast/` records the blocks and transaction hashes. The verifier checks that a callback saw the empty vault in each case, that exactly one capped catch-up landed inside the first window, and that the expired slot produced no payout during the second observation period. Pause the scheduler after collecting the results if you want to stop all scheduled fee use.

## Network references

- [Reactive contracts](https://dev.reactive.network/reactive-contracts)
- [Callback contracts](https://dev.reactive.network/callback-contracts)
- [Origins and destinations](https://dev.reactive.network/origins-and-destinations)

