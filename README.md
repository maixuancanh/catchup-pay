# CatchUp Pay

CatchUp Pay automates recurring payments and lets the payer decide what happens when a payment is missed. A household can allow a family allowance to arrive late within a deadline and budget. If that deadline passes, the vault skips the missed installment and can still pay the next one. Cancelling a service stops future payouts for that plan.

[Try the app](https://catchup-pay.vercel.app/) · [Watch the demo](https://youtu.be/WNklGzyzDZY) · [Compare on-chain outcomes](https://catchup-pay.vercel.app/#proof)

Built for the **Set It and Forget It** track of the **Reactive Omni Buildathon**. The demo runs on **Base Sepolia** and **Reactive Lasna** with test tokens.

## Try it

- **Review without a wallet.** Use the home-page simulation to explore the policy. Open the evidence table to compare three real testnet receipts, or select **Replay** for the earlier single-vault run.
- **Create a real schedule.** Select **Live**, check automation reserves, and connect an Ethereum wallet with Base Sepolia ETH for gas. Claim 100 TEST, choose the family allowance preset, review the amount and deadline, and sign. Open **Activity** to check the outcome and receipt. Cancel the test plan when finished.

## How it works

1. The payer sets the recipient, amount, schedule, and late-payment limit on Base Sepolia. The shared hub creates a separate vault for each payer.
2. The Lasna scheduler reads hub events to track when payments are due. On a matching cron tick it requests a callback to Base Sepolia.
3. The hub checks the callback proxy and authorized scheduler. The vault applies the current plan version, due time, deadline, balance and remaining catch-up budget. It records the result for that period so repeated callbacks cannot pay it twice.

| Component | Responsibility |
| --- | --- |
| [CatchUpHub](src/CatchUpHub.sol) | Creates payer vaults, tracks active payers and accepts authenticated Reactive callbacks. |
| [CatchUpVault](src/CatchUpVault.sol) | Holds test funds and enforces the payer's settlement policy. |
| [CatchUpSharedReactive](src/CatchUpSharedReactive.sol) | Watches hub events and cron on Lasna and requests Base Sepolia reconciliation. |
| [CatchUpTestCredit](src/CatchUpTestCredit.sol) | Provides TEST credit for the shared demo. |
| [Web app](web/src) | Presents simulation, live schedule controls, activity and recorded receipts. |

## Deployed contracts

| Deployment | Base Sepolia · chain 84532 | Reactive Lasna · chain 5318007 |
| --- | --- | --- |
| Public shared app | [`0xf325bc70017b8de4a0f5f109a7aeea498cac35c7`](https://sepolia.basescan.org/address/0xf325bc70017b8de4a0f5f109a7aeea498cac35c7) | [`0xba3a4a2b6373be480c6393aa6b86476404f2379c`](https://lasna.reactscan.net/address/0xba3a4a2b6373be480c6393aa6b86476404f2379c) |
| Recovery within the deadline | [`0x28b6552fc274ef67ccd3c5a8f7c9517a57cc7a3c`](https://sepolia.basescan.org/address/0x28b6552fc274ef67ccd3c5a8f7c9517a57cc7a3c) | [`0xf325bc70017b8de4a0f5f109a7aeea498cac35c7`](https://lasna.reactscan.net/address/0xf325bc70017b8de4a0f5f109a7aeea498cac35c7) |
| Recovery after the deadline | [`0x29ab4b540f6b863708fac2b07246e55e1dac4da8`](https://sepolia.basescan.org/address/0x29ab4b540f6b863708fac2b07246e55e1dac4da8) | [`0x5017555b428f75eddb243a9ab129253523cb4575`](https://lasna.reactscan.net/address/0x5017555b428f75eddb243a9ab129253523cb4575) |

The shared release has on-chain deployment records for the [Base hub](https://sepolia.basescan.org/tx/0x70acfec8354735dd2378a18b3249c6ba4888d17ddf091a1cdb1ecdce2f95567c), the [Lasna scheduler](https://lasna.reactscan.net/tx/0xafcc1e2d6bd84075b4193848ddc50b052ac9ede9d14e08ead685a45e7eff3509) and its [hub configuration](https://lasna.reactscan.net/tx/0x25b3d7597b7f1b9a3baff125cd08403a2db99997d128ed269f19c0df442a2546). The two outage runs used isolated deployments with the same contract builds and schedule policy.

## On-chain evidence

### Callback delivery interrupted by outstanding fees

The Base Sepolia callback proxy had outstanding debt while both payers left their schedules enabled. Lasna requested callbacks during the interruption. An operator cleared the proxy debt in each run. The times below are measured from the first due timestamp. The catch-up deadline was **480 seconds after that timestamp**.

| Scenario | Observed outcome | Transactions |
| --- | --- | --- |
| Fees restored within the deadline | Refill at **+79s**. Reactive paid **30 TEST once** at **+89s**, leaving **70 TEST** in the vault. | [Schedule](https://sepolia.basescan.org/tx/0xe6e38f7b2250a93dc0fcb4b3c3a006268f5328b086430749aa7386f0ba42bacb) · [Operator refill](https://sepolia.basescan.org/tx/0xb846ca5f47a7da372958c5dc50766f27b095d53ea632a545983c61173b74ad35) · [Cron origin](https://lasna.reactscan.net/tx/0xfb58ea18b8047662deae9b7691aeb6fe325ae3d917b199e0425c394afbb7b6a4) · [Lasna reaction](https://lasna.reactscan.net/tx/0xcb635320c46d0b49f8420d37cb12812f49bdf2b503b2902a22db4d351b774cec) · [Base payout](https://sepolia.basescan.org/tx/0xf58bd6038126806fb13fa60ec3a4fb590e4e30a62ad8fa914459c067412fef40) |
| Fees restored after the deadline | Refill at **+481s**. The callback recorded expiry at **+482s**. **0 TEST** paid for the missed period and the vault retained **100 TEST**. | [Schedule](https://sepolia.basescan.org/tx/0xeafc30043d8e4a2164b50919d7b8702fe9e39693d6613720566a5d9f7997a4e9) · [Operator refill](https://sepolia.basescan.org/tx/0x8a9d5be223a53e42d3201e989735cfb7d5a0aa0e2a638c5a9154107753ec8ccf) · [Base expiry callback](https://sepolia.basescan.org/tx/0xa68d014529da09268b59fa73f80c500cfc496260a58ef6348ccf6ac86fb37eec) |
| Next period of the late recovery run | Due at **+600s**. Reactive paid the next installment of **30 TEST once** at **+603s**. | [Cron origin](https://lasna.reactscan.net/tx/0xfff5217026a591a547fd8e034924140b367e9b7c8c80c88500dc90a2ee9fe0dc) · [Lasna reaction](https://lasna.reactscan.net/tx/0xa31656b1221241b1ec96069cf3948d7f811722ee148787df2d58c3fae4821483) · [Base payout](https://sepolia.basescan.org/tx/0xf605fd8c9315515b01dc33f9c8e47556da7d98c8e150d8503ab2fb9d11f5f446) |

The payer nonce stayed at **5** in the first outage run and **10** in the second, from schedule setup through payout. The RPC verification records include blocked callback requests and historical debt, balance and nonce checks. [Early recovery verification](evidence/shared-outage-v2-verification.json) · [Late recovery verification](evidence/shared-outage-late-v2-verification.json)

### Public shared app

| Scenario | Observed outcome | Transactions |
| --- | --- | --- |
| Browser demo in the video | A test wallet claimed credit, created a schedule and received **30 TEST on time**. | [Claim](https://sepolia.basescan.org/tx/0x1f04ed8ce3d7b1821354eb0055b5666763da926815f64492bbd30d064186e56e) · [Schedule](https://sepolia.basescan.org/tx/0x47c4f436b29b2523103d559b350f0fde32db6367869d0f9348997cea821420f5) · [Payout](https://sepolia.basescan.org/tx/0xbec40209634cf7af591fbde91a962675abc76bf5a2bfd1a4ee08813f84a20179) · [Cancel test plan](https://sepolia.basescan.org/tx/0xb3ab58e67600e250293b29d8e5727763fe9a1c81e1a8dbee82465dd7d2365593) |
| Catch-up while the service plan was cancelled | **30 TEST** to the family and **0** to the cancelled service. | [Cron origin](https://lasna.reactscan.net/tx/0x5930f0f29c7abc876d1939384b6e939b59b8bf7fb1ea3e2abfa7a8056f413d39) · [Lasna reaction](https://lasna.reactscan.net/tx/0x31268a4c1e200154eaf696afff1f597b6f3bab277855a9fb74aa842de47c9377) · [Base callback](https://sepolia.basescan.org/tx/0x6f4b8ec3495f87fa4c5be1ee35128a7c0825638424249ca9f0d54ae335a48723) |
| Resume after expiry | **0 TEST** for the old period, with **100 TEST** retained. | [Cron origin](https://lasna.reactscan.net/tx/0x1d3603454d919686b9af63b08f6e41eda454931ca96d7560ce0354c97cb855d0) · [Lasna reaction](https://lasna.reactscan.net/tx/0xdab1f02c3a595642de335b026b628dd67ab9b3595370517d8b0d6c3822977383) · [Base callback](https://sepolia.basescan.org/tx/0x727e50a8201d0b3d89a07ceba4a6f10c681c4e06f06d60955808b2e4bde1aa62) |
| Another wallet stays active | **30 TEST paid on time** in the same multi-wallet test. | [Cron origin](https://lasna.reactscan.net/tx/0x4eee5931da5611b09f02783b418a9f5a8cbdfeb7751b63cbdebfa0513e820013) · [Lasna reaction](https://lasna.reactscan.net/tx/0x2741bafe07cd8156b32953db81becd905d8805b7222309cb9e847de47d36a83d) · [Base callback](https://sepolia.basescan.org/tx/0x6b69ce1d83f0c8cf9dda5ad9d9c1146ac5f2dfa6f1b453e34def4f262f2c7816) |
| Fresh schedule after scheduler refill | **30 TEST paid automatically**. The payer nonce stayed at **2** from setup through payout. | [Lasna refill](https://lasna.reactscan.net/tx/0xad77f9a1513b32556b1105b4da979570d43e0b9dd676c71519976f5b4280b9e5) · [Schedule](https://sepolia.basescan.org/tx/0x5476306f5c2e8340635713c884b5e698db10cf1a86c72d1d7fa785a3d077c8bb) · [Payout](https://sepolia.basescan.org/tx/0xc432f956f7c8e3b306021cc2f74c735431cbf0d94aa1e262e9954dfbe6672582) · [Cancel test plan](https://sepolia.basescan.org/tx/0xbb390a238b888ee888292b9fb32b99ca6f97990481bf84c32776ab9a91b48342) |

[Browser demo record](evidence/shared-recovery-v2-video-run.json) · [Multi-wallet test record](evidence/shared-recovery-v2-auto-matrix.json) · [Scheduler refill verification](evidence/shared-recovery-v2-live-restored-0xad77f9a1513b32556b1105b4da979570d43e0b9dd676c71519976f5b4280b9e5.json) · [Reviewer guide](SUBMISSION.md)

## Run and verify locally

Use Git, Foundry, PowerShell and Node.js 22.12+ or 24. From the repo root:

```powershell
pwsh -NoProfile -File ./scripts/install-dependencies.ps1
forge test
npm --prefix web ci
npm --prefix web run build
npm --prefix web run dev -- --host 127.0.0.1
```

To connect the local **Live** tab to the public deployment, set the shared hub in `web/.env.local`.

```dotenv
VITE_CATCHUP_SHARED_HUB=0xf325bc70017b8de4a0f5f109a7aeea498cac35c7
VITE_BASE_SEPOLIA_RPC_URL=https://base-sepolia-rpc.publicnode.com
VITE_LASNA_RPC_URL=https://lasna-rpc.rnk.dev/
```

To reproduce the outage checks, install Python and PyCryptodome. The scripts read testnet RPC data and write local verification reports. They require no wallet signer.

```powershell
python -m pip install pycryptodome
python scripts/verify-shared-outage.py
python scripts/verify-shared-outage.py after-expiry
```

The Foundry suite covers expiry boundaries, cancellation, stale plan versions, duplicate callbacks, wallet isolation and shared capacity. Deployment operators can use the [shared testnet deployment script](scripts/deploy-shared-testnet.ps1) and inspect the [evidence files](evidence/README.md).

## Testnet operating limits

The shared deployment supports eight active payers. Live payments depend on funded Lasna scheduler and Base Sepolia callback reserves. The app shows reserve and debt status. The outage tests used an operator-funded repair. The recorded receipts remain independently verifiable when live reserves are depleted.

[MIT License](LICENSE)
