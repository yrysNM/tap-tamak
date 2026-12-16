# Delivery zone

Checkout (`POST /orders/prepare`, `POST /orders`, multipart checkout) enforces two rules,
defined in `src/modules/order/delivery-zone.util.ts`:

1. The delivery point must lie in one of `DELIVERY_DISTRICTS` (Auezov, Bostandyk).
   Boundaries: `src/modules/order/delivery-districts.data.ts`, generated from the mobile
   app's `lib/features/geo/data/delivery_districts_data.dart` (OpenStreetMap relations
   3072808 and 3390291) so app and server agree.
2. Every cook in the cart must be within `MAX_COOK_DISTANCE_KM` (2 km, haversine) of the
   delivery point. A cook without coordinates is rejected when a delivery point is known.

The client sends the point as `deliveryLatitude` / `deliveryLongitude` (both or neither).
It is stored on `Order` (nullable columns, migration `20261209120000_order_delivery_coordinates`).

## Errors

400 with a stable code at the start of `message`:

| Code | When |
| --- | --- |
| `DELIVERY_COORDS_REQUIRED` | no coordinates and `REQUIRE_DELIVERY_COORDS=true` |
| `DELIVERY_OUTSIDE_ZONE` | point outside the delivery districts |
| `COOK_TOO_FAR` | a cook is farther than 2 km from the point |
| `COOK_LOCATION_UNKNOWN` | a cook has no coordinates |

## Environment

`REQUIRE_DELIVERY_COORDS` (default `false`). Coordinates that are sent are always checked.
While `false`, checkouts without coordinates (web app, older mobile builds) still go through
unchecked. Set it to `true` once every client sends coordinates.

`DISTANCE_EXEMPT_USER_IDS` (default empty): comma-separated user ids of test accounts whose
orders skip rule 2 (cook distance). Rule 1 (districts) still applies to them.

## Rollout

1. Deploy the server with `REQUIRE_DELIVERY_COORDS` unset (nothing changes for clients that
   send no coordinates; the migration runs on startup).
2. Release app builds that send `deliveryLatitude` / `deliveryLongitude` (the server
   rejects unknown fields, so apps must not send them before step 1).
3. When old builds and the web app are updated or retired, set `REQUIRE_DELIVERY_COORDS=true`.
