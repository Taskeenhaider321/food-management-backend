# Supplier Management

Supplier Management owns supplier records and their approval lifecycle.

## Flow

```mermaid
flowchart TD
  Create[Create supplier] --> Pending[Pending supplier]
  Pending --> Approve[Approve]
  Pending --> Disapprove[Disapprove with reason]
  Approve --> Qualified[Qualified supplier]
  Disapprove --> Returned[Returned/not qualified]
```

## Supplier

Routes:

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/suppliers` | Create supplier. |
| `GET` | `/suppliers/all/:departmentId` | List suppliers by department. |
| `GET` | `/suppliers/:id` | Read supplier. |
| `PATCH` | `/suppliers/:id` | Update supplier details and certifications. |
| `PATCH` | `/suppliers/approve` | Approve supplier. |
| `PATCH` | `/suppliers/disapprove` | Disapprove supplier. |
| `DELETE` | `/suppliers` | Delete supplier. |
| `DELETE` | `/suppliers/all` | Delete all suppliers. |

Data owned: supplier identity, linked user/profile behavior, department, company context, approval status, approver/disapprover metadata.

Important behavior:

- Creation checks user email uniqueness.
- Creation and deletion run through profile transaction behavior.
- Editing an approved supplier's name, type, products, risk or certifications returns it to `pending_review`. Contact person, contact numbers and address do not affect approval.
- Approved suppliers cannot be disapproved again by current service rules.

