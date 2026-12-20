# ADR 0002 — Geo-fencing with native polygon, not PostGIS

**Status:** Accepted · 2026-07

## Context

Sites need geo-fences so attendance marked far from the site can be flagged.
The obvious tool is PostGIS.

## Decision

Use PostgreSQL's native `polygon` and `point` types with the `<@` containment
operator and `<->` distance operator. No PostGIS.

## Rationale

The only spatial question in R1 is *"is this point inside, or within N metres
of, this polygon"*. Treating lat/lon as planar introduces error that is
negligible at site scale (hundreds of metres) and far below the GPS accuracy
of the handsets involved — the buffer exists to absorb GPS error, which is an
order of magnitude larger.

Avoiding PostGIS keeps the deployment simple: any managed PostgreSQL works, no
extension provisioning, no version pinning, and the local dev setup is one
`createdb`.

## Revisit when

District- or corridor-level spatial analytics is needed — migration flow
mapping, catchment analysis, distance matrices. At that point add PostGIS and
migrate `site.geofence` to `geography(Polygon,4326)`. The containment call is
already isolated behind `is_within_geofence()`, so the change is one function.
