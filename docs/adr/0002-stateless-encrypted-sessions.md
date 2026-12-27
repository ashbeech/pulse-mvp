# ADR 2: Sessions live in an encrypted cookie

**Status:** accepted

**Context.** The demo stops Redis on purpose. Login has to survive that, and any API replica must accept any user.

**Decision.** The session is an encrypted token (JWE, A256GCM) in an HttpOnly cookie. It holds the user, the organisation they are working in, their role there and an eight-hour expiry. Switching organisation checks the membership and issues a new cookie. The `jose` library does the encryption.

**Trade-offs.** A session cannot be revoked before it expires, and a role change takes effect at the next login. Every service that reads the cookie needs the secret.

**Alternatives.** Redis sessions can be revoked, but login would fail during a Redis outage. Postgres sessions can also be revoked, at the cost of a query per request. Production would use short sessions plus a revocation check.
