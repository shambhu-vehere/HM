# License

This directory holds the application's license metadata as a single JSON
file. The backend's `/api/license` route reads and writes this file — no
database is involved, so an operator can hand-edit it or replace it via
tooling.

## File

```
license/license.json
```

## Schema

| Field          | Type     | Notes                                                                 |
| -------------- | -------- | --------------------------------------------------------------------- |
| `license_type` | string   | One of `Monthly`, `Quarterly`, `Annual`, `Trial`                      |
| `start_date`   | date     | ISO `YYYY-MM-DD`                                                      |
| `expiry_date`  | date     | ISO `YYYY-MM-DD`                                                      |
| `status`       | string   | `Active` / `Expired` — always recomputed from `expiry_date` on read   |
| `licensee`     | string   | Optional — customer / deployment name shown on the About page         |
| `license_key`  | string   | Optional — held for future online validation; never shown in the UI   |

## Example

```json
{
  "license_type": "Annual",
  "start_date": "2026-01-01",
  "expiry_date": "2027-01-01",
  "status": "Active",
  "licensee": "Vehere Technologies Pvt Ltd"
}
```

If this file is missing on first boot, the backend auto-seeds a 30-day
Trial license so the About page still renders for a fresh install.
