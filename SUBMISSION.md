# CatchUp Pay

**Track** Set It and Forget It

CatchUp Pay lets people decide what happens when a recurring payment is missed. A family allowance can be paid late within a limit, while a cancelled service receives nothing. The vault checks the current period, permission and budget when Reactive delivers its callback.

| Open | What you can verify |
|---|---|
| [Inspect the recorded recovery](https://catchup-pay.vercel.app/#proof) | Follow the operator refill, Lasna reaction and 30 TEST payout without connecting a wallet. |
| [Create a testnet schedule](#try-the-shared-app) | Use your Base Sepolia wallet to create a schedule and inspect the resulting receipt. |

## Start with the recorded testnet recovery

1. On the isolated outage deployment, Lasna emitted four callback requests while the Base Sepolia proxy had outstanding debt. The first period missed its on-time window and the vault still held 100 TEST. A historical RPC call using the real request returns `InDebt`. [Outage record](evidence/shared-outage-v2.json) · [RPC verification](evidence/shared-outage-v2-verification.json)
2. An operator wallet funded the proxy. The payer left the schedule enabled and sent no transaction after setting it up. Cron10 triggered Reactive, the Base callback paid 30 TEST inside the catch-up window, and the vault retained 70 TEST. The payer nonce stayed at 5 through the payout. [Repair](https://sepolia.basescan.org/tx/0xb846ca5f47a7da372958c5dc50766f27b095d53ea632a545983c61173b74ad35) · [Cron](https://lasna.reactscan.net/tx/0xfb58ea18b8047662deae9b7691aeb6fe325ae3d917b199e0425c394afbb7b6a4) · [Reaction](https://lasna.reactscan.net/tx/0xcb635320c46d0b49f8420d37cb12812f49bdf2b503b2902a22db4d351b774cec) · [Payout](https://sepolia.basescan.org/tx/0xf58bd6038126806fb13fa60ec3a4fb590e4e30a62ad8fa914459c067412fef40)
3. Repeat the read-only check with `python scripts/verify-shared-outage.py` (Python and PyCryptodome). The isolated deployment uses the same contract builds as the shared demo. [Outage hub](https://sepolia.basescan.org/address/0x28b6552fc274ef67ccd3c5a8f7c9517a57cc7a3c) · [Outage scheduler](https://lasna.reactscan.net/address/0xf325bc70017b8de4a0f5f109a7aeea498cac35c7)

### What changes when the operator restores service after expiry?

On a second isolated deployment with the same schedule policy, the operator cleared the Base proxy debt after the 480-second catch-up window. Reactive marked period 0 expired and the vault retained all 100 TEST. It then paid 30 TEST exactly once for period 1, on time. The payer's nonce stayed at 10 from setup through payout. The test schedule was cancelled after settlement. [Repair](https://sepolia.basescan.org/tx/0x8a9d5be223a53e42d3201e989735cfb7d5a0aa0e2a638c5a9154107753ec8ccf) · [Expiry](https://sepolia.basescan.org/tx/0xa68d014529da09268b59fa73f80c500cfc496260a58ef6348ccf6ac86fb37eec) · [Cron](https://lasna.reactscan.net/tx/0xfff5217026a591a547fd8e034924140b367e9b7c8c80c88500dc90a2ee9fe0dc) · [Reaction](https://lasna.reactscan.net/tx/0xa31656b1221241b1ec96069cf3948d7f811722ee148787df2d58c3fae4821483) · [Next payout](https://sepolia.basescan.org/tx/0xf605fd8c9315515b01dc33f9c8e47556da7d98c8e150d8503ab2fb9d11f5f446) · [RPC verification](evidence/shared-outage-late-v2-verification.json)

## Try the shared app

Open the [public CatchUp Pay demo](https://catchup-pay.vercel.app/) and select **Live**. Use an Ethereum wallet with Base Sepolia ETH for gas. The home simulation and **Replay** are available without a wallet.

Open **Live** and check automation funding before signing. Connect a wallet with Base Sepolia ETH for gas, claim 100 TEST and use a schedule preset. In **Activity**, open the receipt and look for the recipient, amount and period outcome. Cancel or pause the schedule when finished to free an active slot. [Shared hub](https://sepolia.basescan.org/address/0xf325bc70017b8de4a0f5f109a7aeea498cac35c7) · [Shared Lasna scheduler](https://lasna.reactscan.net/address/0xba3a4a2b6373be480c6393aa6b86476404f2379c)

| Shared testnet run | Observed result |
|---|---|
| Resume within the catch-up window, with service cancelled | 30 TEST to the family, 0 to the service, 70 retained. [Callback](https://sepolia.basescan.org/tx/0x6f4b8ec3495f87fa4c5be1ee35128a7c0825638424249ca9f0d54ae335a48723) |
| Resume after expiry | Skip recorded for the old period, 0 paid, all 100 retained. [Callback](https://sepolia.basescan.org/tx/0x727e50a8201d0b3d89a07ceba4a6f10c681c4e06f06d60955808b2e4bde1aa62) |
| Another wallet stays active | 30 TEST paid on time. [Callback](https://sepolia.basescan.org/tx/0x6b69ce1d83f0c8cf9dda5ad9d9c1146ac5f2dfa6f1b453e34def4f262f2c7816) |

The first two idle hours used 0.157931 lREACT, or 0.0789655 lREACT per hour on Lasna. A fresh live schedule depends on current reserves on both networks. The shared demo supports eight active payers. [Idle measurement](evidence/shared-recovery-v2-deployment.json) · [Wallet and period evidence](evidence/shared-recovery-v2-auto-matrix.json) · [Full cross-chain links](evidence/shared-recovery-v2-callbacks.json)

After a scheduler refill on December 2, both networks reported zero debt. A fresh wallet claimed 100 TEST, created a schedule, and received one on-time payout of 30 TEST through the callback proxy. Its transaction nonce stayed at 2 through the payout. The test schedule was cancelled afterwards. [Refill](https://lasna.reactscan.net/tx/0x176dc611aff3f9219b55eab9a421542230a548ff8e2e5527deb8f91f56c55715) · [Payout](https://sepolia.basescan.org/tx/0x39e8b452b4a6eed5087691dada4f17fa965225a5883be42e731af6c7bafb9510) · [Smoke-test record](evidence/shared-recovery-v2-live-restored.json)

Watch the [shared testnet demo, 1 minute 58 seconds](https://catchup-pay.vercel.app/catchup-pay-demo.mp4). The captioned recording shows a fresh schedule, its payout and both outage outcomes. The [public source and setup guide](https://github.com/maixuancanh/catchup-pay) include the contract code and local verification steps.
