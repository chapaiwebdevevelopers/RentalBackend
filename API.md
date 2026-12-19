# API Reference

Base URL (local): `http://localhost:5000`

Protected endpoints require:

```
Authorization: Bearer <JWT>
```

Tokens are issued by the Next.js client at `GET /api/auth/token` using the shared `JWT_SECRET` and contain `sub` (user id), `role`, `email`, and `name`.

## Health

### `GET /`
Returns `Running Express`.

## Equipment

### `GET /equipments`
Public catalog. Query parameters:

| Param | Description |
| --- | --- |
| `ownerId` | Exact owner id match |
| `approved=true` | Only publicly visible statuses (`Approved`, `Available`, `Rented`, `Maintenance`) |
| `status` | Exact status |
| `availability` | `Available`, `Rented`, or `Maintenance` |
| `category` | Exact category |
| `rentalType` | `Daily`, `Weekly`, or `Monthly` |
| `search` | Case-insensitive search in name, location, category |
| `minPrice` / `maxPrice` | Rental price range |
| `sort` | `recent` (default), `price-asc`, `price-desc` |
| `page` / `limit` | Optional pagination; sets `X-Total-Count`, `X-Page`, `X-Limit` |

### `GET /equipments/:id`
Public details for a visible listing, with an `owner` object (`id`, `name`, `email`, `image`, `phone`, `companyName`, `address`, `createdAt`).

### `POST /addequipments` — Owner
Body: equipment fields. Server forces `ownerId` from the token and `status: "Pending"`.

### `PATCH /equipments` — Admin
Body: `{ equipmentId, nextStatus }`.

### `PUT /equipments/:id` — Owner (own) / Admin
Updates allowed fields. Owners cannot change approval status; admins may send `status`.

### `DELETE /equipments/:id` — Owner (own) / Admin

## Favorites — Customer

| Method | Route | Description |
| --- | --- | --- |
| GET | `/favorites` | List favorites with populated equipment |
| GET | `/favorites/status?equipmentId=` | `{ favorited: boolean }` |
| POST | `/favorites` | Body `{ equipmentId }`; idempotent upsert |
| DELETE | `/favorites/:equipmentId` | Remove favorite |

## Bookings

### `POST /bookings` — Customer
Body:

```json
{
  "equipmentId": "24-hex-id",
  "startDate": "2026-12-20",
  "endDate": "2026-12-25",
  "quantity": 2,
  "contactNumber": "+1 555 012 3456",
  "deliveryAddress": "123 Main St",
  "additionalNotes": "Optional notes"
}
```

- Daily pricing uses inclusive calendar days; Weekly uses `ceil(days / 7)`; Monthly uses inclusive months (`YYYY-MM`).
- Validates quantity, contact, address, availability, and requested stock.
- Atomically decrements `availableQuantity`; restores it if the insert fails.
- Creates booking with `status: "PENDING"` and `paymentStatus: "PENDING"`.

### `GET /bookings/customer` — Customer
Returns only the authenticated customer's bookings with populated equipment.

### `GET /bookings` — Owner
Returns bookings for the authenticated owner's equipment, enriched with customer name/email.

### `GET /booking` — Admin
Returns all bookings, enriched with customer, owner, and equipment summaries.

### `PUT /bookings/:id/status` — Scoped by role
Body `{ status }`.

- Customer: may only cancel (`CANCELLED`) their own `PENDING` booking.
- Owner: may update status of their own equipment's bookings.
- Admin: may update any booking.
- Moving to `CANCELLED` or `REJECTED` restores reserved stock once.

## Payments — Admin

### `GET /payments`
Lists payment documents recorded by the client checkout success flow (keyed by `stripeSessionId`).

## Analytics

### `GET /analytics/admin` — Admin
Returns totals, `roleCounts`, `equipmentStatusCounts`, `bookingStatusCounts`, `monthlyBookings`, and `monthlyRevenue` for the last 6 months. Revenue uses `payments` when present, falling back to paid bookings.

### `GET /analytics/owner` — Owner
Returns totals, `bookingStatusCounts`, `monthlyEarnings`, and `monthlyBookings` scoped to the authenticated owner.

## Users & Profiles

| Method | Route | Access | Description |
| --- | --- | --- | --- |
| GET | `/dashboard/owner/profile` | Owner | Authenticated owner profile |
| GET | `/users` | Admin | All users (password omitted) |
| PATCH | `/userstatus` | Admin | Body `{ userId, nextStatus }` |
| PATCH | `/updateroles` | Admin | Body `{ userId, nextRole }` |

## Errors

- `400` validation error — `{ message }`
- `401` missing/invalid token — `{ message }`
- `403` insufficient role/ownership — `{ message }`
- `404` missing resource or unknown route — `{ message }`
- `500` server error — `{ message }`
- `409` booking conflict (unavailable / insufficient stock)
