# Backend tasks — owner equipment CRUD

> **Status: completed.** The routes below are implemented in `index.js` with JWT
> authentication and role checks (owner scoped to own equipment, admin for approvals).
> See `API.md` for the full API reference.

The owner dashboard in `../rentalclient` already sends these requests.

| Method | Route | Status |
| --- | --- | --- |
| POST | `/addequipments` | done (owner) |
| GET | `/equipments?ownerId=<id>` | done (public) |
| PUT | `/equipments/:id` | done (owner/admin) |
| DELETE | `/equipments/:id` | done (owner/admin) |

Collection: `rentaldb.equipments` (`equipmentsCollection` already exists in `index.js`).
You will need `ObjectId` from the `mongodb` driver for the `:id` routes.

> The public catalog page (`/equipments`) was removed from the client, so the
> `approved` / `search` / `price` / `availability` / `sort` filters are **not** needed.
> Only the owner filter below is consumed by the UI.

---

## Equipment document shape

Exactly what the client sends in `POST /addequipments` and `PUT /equipments/:id`
(see `rentalclient/type/equipment.ts`):

| Field | Type | Notes |
| --- | --- | --- |
| `ownerId` | string | Better Auth user id of the owner |
| `name` | string | |
| `description` | string | |
| `category` | string | one of `EQUIPMENT_CATEGORIES` |
| `rentalPrice` | number | |
| `rentalType` | string | `"Daily" \| "Weekly" \| "Monthly"` |
| `location` | string | |
| `availableQuantity` | number | |
| `condition` | string | one of `EQUIPMENT_CONDITIONS` |
| `brand` | string | |
| `model` | string | |
| `imageUrl` | string | uploaded to ImgBB by the client first |
| `termsAndConditions` | string | |
| `status` | string | `Pending \| Approved \| Available \| Rented \| Maintenance \| Rejected` |
| `createdAt` | string (ISO) | set by the client on create |

MongoDB adds `_id` (`ObjectId`). The client maps `_id` → `id` itself.

---

## Task 1 — `GET /equipments`

**Why:** the dashboard table (`components/dashboard/owner/equipments/equipments-table.tsx`)
loads `GET /equipments?ownerId=<id>` and expects **all** of that owner's listings,
including `Pending` and `Rejected`.

**Requirements**

- Read `req.query.ownerId`; if present filter case-insensitively and exactly:
  `ownerId: { $regex: "^<id>$", $options: "i" }` (escape the value first).
- No `ownerId` → return everything (useful for debugging).
- Respond with a **plain array**: `res.send(await equipmentsCollection.find(query).toArray())`.
  Not `{ data: [...] }` — the client accepts `{ data }` too, but keep it simple.
- Optional: sort newest first (`{ _id: -1 }`).

**Test**

```bash
curl "http://localhost:5000/equipments?ownerId=<ownerId>"
```

---

## Task 2 — `PUT /equipments/:id` (edit equipment)

**Why:** the dashboard's edit dialog (`AddEquipmentForm`) saves through
`updateEquipment(id, payload)`.

**Requirements**

1. Validate `req.params.id` with `ObjectId.isValid`; otherwise
   `400 { message: "Invalid equipment id." }`.
2. Strip `_id` (and `id` if present) from the body so it can't be overwritten:
   `const { _id, ...updates } = req.body`.
3. `updateOne({ _id: new ObjectId(id) }, { $set: { ...updates, updatedAt: new Date().toISOString() } })`.
4. `matchedCount === 0` → `404 { message: "Equipment not found." }`.
5. Success → `200` with `{ acknowledged, matchedCount, modifiedCount }` (the shape the
   client's TypeScript expects).
6. `try/catch`: log the error, respond `500 { message: "Failed to update equipment." }`.

**Notes**

- `$set` will happily store junk keys, so whitelist the fields from the table above
  (or at least ignore `_id`).
- No auth yet — "only the owner (`ownerId`) may edit" is an optional stretch goal.

**Test**

```bash
curl -X PUT http://localhost:5000/equipments/<id> \
  -H "Content-Type: application/json" \
  -d "{\"name\":\"Updated camera\",\"rentalPrice\":55}"
```

Expect `matchedCount: 1`; a valid but unknown ObjectId → `404`; `abc` → `400`.

---

## Task 3 — `DELETE /equipments/:id`

**Why:** the per-row delete button in the equipment table.

**Requirements**

1. Validate the id (`ObjectId.isValid` → else `400`).
2. `deleteOne({ _id: new ObjectId(id) })`.
3. `deletedCount === 0` → `404 { message: "Equipment not found." }`.
4. Success → `{ acknowledged, deletedCount }` — the client checks
   `result?.deletedCount` before showing "Equipment deleted".
5. `try/catch` → `500 { message: "Failed to delete equipment." }`.

**Test**

```bash
curl -X DELETE http://localhost:5000/equipments/<id>      # deletedCount: 1
curl -i -X DELETE http://localhost:5000/equipments/<id>   # 404 the second time
```

---

## Task 4 — re-enable the client calls

`rentalclient/lib/actions/actions.ts` currently throws on purpose for both mutations:

```ts
export const updateEquipment = async (id, data) => {
  throw new Error("updateEquipment is not implemented yet. ...")
}
export const deleteEquipment = async (id) => {
  throw new Error("deleteEquipment is not implemented yet. ...")
}
```

Once the routes exist, restore the real calls (keep the signatures):

```ts
return apiMethod<
  CreateEquipmentPayload,
  { matchedCount?: number; modifiedCount?: number }
>("PUT", `equipments/${id}`, data);

return apiMethod<never, { deletedCount?: number; message?: string }>(
  "DELETE",
  `equipments/${id}`
);
```

The read side needs no client change: `lib/api/equipment.ts` (`getMethodApi`) and the
dashboard table already call `GET /equipments` — they will start working as soon as
Task 1 is done.

---

## Done when

- [x] `GET /equipments?ownerId=…` returns that owner's listings as an array
- [x] `PUT /equipments/:id` updates only the provided fields and stamps `updatedAt`
- [x] `DELETE /equipments/:id` removes one document
- [x] Invalid id → 400, missing document → 404, DB error → 500 on all `:id` routes
- [x] Client stubs replaced; add → edit → delete works end to end in the dashboard
