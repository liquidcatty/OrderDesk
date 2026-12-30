# OrderDesk · B2B order automation with n8n

[![Tests](https://github.com/liquidcatty/OrderDesk/actions/workflows/test.yml/badge.svg)](https://github.com/liquidcatty/OrderDesk/actions/workflows/test.yml)
[Workflow](OrderDesk.json) · [Sample order](example.json) · [Test cases](tests/domain.test.js) · [Three-minute demo](#three-minute-demo)

**What happens when an ERP saves a purchase order but the acknowledgement never arrives?** OrderDesk lets you reproduce that failure in the dashboard. After two delivery attempts, the ERP contains one document and the warehouse has reserved the stock once.

![OrderDesk running on n8n with a price mismatch awaiting review](preview.png)

## Business case

A lighting wholesaler receives purchase orders from a partner portal. Buyers sometimes resubmit a purchase order (PO), quote an outdated price or request more units than the warehouse can supply. Manually reviewing every order slows fulfilment. Automatically accepting every order risks duplicate shipments and pricing errors.

OrderDesk routes routine orders straight to the ERP. An operator reviews price differences, orders above a customer’s spending limit and stock shortages. The operator can approve a price or limit exception. Stock must be available before an order can proceed.

This is a **local portfolio demo** with synthetic customer and product data. The catalogue, warehouse and ERP are simulated. The n8n workflow, HTTP requests, inventory transactions and retry queue run locally. No external business accounts are required.

## Quick start

Use Node.js 24 LTS and npm. On Windows, use `npm.cmd` if PowerShell blocks `npm`.

```sh
git clone https://github.com/liquidcatty/OrderDesk.git
cd OrderDesk
npm run setup
npm run live
```

Setup installs n8n 2.50.22 in `.runtime/engine`. The first installation and startup may take several minutes. The live command imports [OrderDesk.json](OrderDesk.json), publishes it in a dedicated profile under `.runtime/profile` and starts the dashboard.

Open the **[operations dashboard](http://127.0.0.1:8787)** once n8n is ready. Use the [n8n editor](http://127.0.0.1:5678) to inspect the workflow. On first access the editor may ask you to create a local owner account.

| Option | How to use it |
|---|---|
| Local n8n | Keep ports 5678, 5679 and 8787 free. Stop the processes with Ctrl+C. Each `npm run live` imports the repository version. Export any manual edits first. Use a dedicated demo profile. |
| Existing n8n installation | Import and publish the JSON in a local instance on port 5678, then run `npm start`. The HTTP nodes assume both processes share the same host. Adjust the networking before using containers. |
| Standalone simulator | Run `npm run demo` without installing n8n. Node.js handles orchestration using the same rules and storage. The dashboard identifies the active mode. |
| Fresh database | The default file is `desk.sqlite`. Set `DESK_DB` to a new path before starting, for example `$env:DESK_DB = 'demo-02.sqlite'` in PowerShell. Use `:memory:` for a temporary session. |

## Three-minute demo

Start with an empty database. Select a row to see order lines and review actions. The worker checks the queue every ten seconds. **Send next order** runs an extra check on demand.

| Step | Action | Expected result |
|---|---|---|
| 1 | Set the ERP simulator to **Lost acknowledgement** and add a **Standard order**. | LED-24 stock drops from 120 to 118. The ERP records the document before the first attempt reports a failure. |
| 2 | Select **Resubmit order** and wait for the retry. | One order, two delivery attempts, one ERP document and 118 units left. Restore **Normal operation**. |
| 3 | Add a **Price mismatch**. Expand the row and select **Approve** or **Reject**. | The buyer offered PLN 21 per KIT-10 against a list price of PLN 25. Approval reserves ten units. Rejection leaves inventory unchanged. |
| 4 | Add an **Insufficient stock** order. Try approving it, add 100 units of DRV-60 and approve again. | The first approval is blocked. After replenishment and reservation, 95 units remain. |
| 5 | Select **Permanent rejection**, add a standard order and wait for dispatch. Restore normal operation and select **Requeue**. | The order moves from **On hold** to the queue and keeps its original reservation. |

## Workflow

```mermaid
flowchart LR
  A[POST orders] --> B{Validate and check PO}
  B -->|Invalid or duplicate| C[HTTP response]
  B -->|New order| D{Price, stock and limit}
  D -->|Within policy| E[Reserve stock and queue]
  D -->|Exception| F[Operator review]
  F -->|Reject| G[Closed]
  F -->|Approve and check stock| E
  E --> H[Timer or POST dispatch]
  H --> I[Claim a 30-second lease]
  I --> J{ERP}
  J -->|Acknowledged| K[Save ERP reference]
  J -->|Transient failure| H
  J -->|Permanent failure or retry limit| L[On hold]
  L -->|Requeue| H
```

The [n8n workflow](OrderDesk.json) combines three webhooks, a schedule trigger, Code nodes, IF branches, HTTP requests and webhook responses. The [local service](server.js) hosts the dashboard, API and simulated ERP. The [SQLite store](store.js) reserves inventory and marks an order as `queued` in one transaction. Each order row also serves as a durable queue entry.

### Failure handling

| Risk | Control | Observable behaviour |
|---|---|---|
| Duplicate submission | Unique customer and PO pair, with lines sorted by SKU | Identical content returns the original record. Changed content under the same key returns HTTP 409. |
| Two buyers request the last unit | Recheck the order inside `BEGIN IMMEDIATE` and decrement inventory conditionally | A routing change returns 409. Resubmission evaluates the current stock. |
| Worker stops after claiming a job | Each claim issues a lease token | Another worker can reclaim it after 30 seconds. An acknowledgement carrying a superseded token is rejected. |
| ERP unavailable | Retries become eligible after 5 and 10 seconds | A permanent failure or three failed attempts put the order on hold for manual review. |
| Lost acknowledgement | The ERP uses the order ID as a unique key | Repeating the same payload returns the original ERP reference. |

Delivery may happen more than once. A single ERP document depends on the receiving system honouring the idempotency key. For an ERP without that capability, reconcile the external order reference before retrying. The lost acknowledgement scenario commits the document and returns a transient failure signal to simulate a missing receipt.

## API

```sh
curl -i http://127.0.0.1:8787/api/orders -H "Content-Type: application/json" --data-binary @example.json
```

In Windows PowerShell, use `curl.exe` and quote `"@example.json"`. The [sample order](example.json) contains eight LED-24 units and two DRV-60 units, worth PLN 880 before tax.

- All amounts are integer minor units. For example, `6500` means PLN 65.00. The demo accepts PLN only.
- Identifiers contain 1–40 uppercase ASCII letters, digits or hyphens and start with a letter or digit.
- Each order contains 1–50 unique SKUs, with 1–10,000 units per line. Unit prices range from 1 to 100,000,000 minor units.
- The per-order limit is PLN 5,000 for NOVA and PLN 15,000 for ATLAS.

| Method and path | Request | Result |
|---|---|---|
| POST `/api/orders` | [Order JSON](example.json) | 200 with `id` and `state`, 409 for conflicting content, 422 for invalid input |
| POST `/api/decision` | `{"id":1,"action":"approve"}` | Accepts `approve`, `reject` or `replay`. A stale decision returns 409. |
| POST `/api/dispatch` | `{}` | One eligible job or `{"idle":true}` |
| GET `/api/state` | — | Latest 100 orders, 30 events, inventory and ERP document count |
| POST `/api/fault` | `{"mode":"lost"}` | Sets the global simulation mode to `ok`, `lost`, `down` or `reject` |
| POST `/api/restock` | `{"sku":"DRV-60"}` | Adds 100 units |

In live mode the first three endpoints forward requests to `/webhook/desk/orders`, `/webhook/desk/decision` and `/webhook/desk/dispatch` on port 5678. The workflow calls `/internal/*` on port 8787. Internal responses carry business errors in the `status` field. The response node maps that field to the outgoing HTTP status code.

## Testing and maintenance

```sh
npm test
npm run build
git diff --exit-code OrderDesk.json
```

The [workflow generator](workflow.js) embeds the same [business rules](policy.js) used by the local simulator. Rebuild the JSON after changing those rules. The [test suite](tests/domain.test.js) uses isolated databases and a controlled clock. It also checks recovery from a process restart after an ERP write. [GitHub Actions](.github/workflows/test.yml) checks the generated export and runs HTTP tests in both modes.

For a live integration test, start `npm run live` with an **empty demo database**. Run `node smoke.js` in a second terminal. For standalone mode use `node smoke.js --standalone`. The test submits concurrent orders, changes the ERP mode and leaves two documents in the database. Use synthetic data only.

If the dashboard returns 502, check n8n readiness, publication status and the HTTP node addresses. If an interrupted execution leaves an order in `sending`, allow the lease to expire. For a `dead` order, investigate the ERP response before requeueing. Orders on hold keep their inventory reservations.

## Production considerations

- **Access control.** The demo assumes a trusted local machine. Keep its unauthenticated endpoints off the public internet. A deployment needs authenticated webhooks, operator permissions, approval attribution, TLS and secret management.
- **Inventory ownership.** A production warehouse management system should own stock reservations. Define when to release abandoned reservations and how to reconcile missing ERP records.
- **Capacity and monitoring.** The timer claims one job every ten seconds. Measure queue age, tune concurrency to the ERP rate limit and alert on overdue jobs or repeated lease expiry.
- **Business impact.** Track the share of orders processed without review, median time to ERP confirmation and overdue exceptions. Measure a customer baseline before estimating savings. Dashboard figures are synthetic.
