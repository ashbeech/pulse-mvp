# ADR 7: The Lab controls Docker through a restricted proxy

**Status:** accepted, for local demonstrations only

**Context.** The Lab stops and starts real containers. That needs the Docker socket, and the socket gives root on the machine that runs Docker. With Colima, that machine is a virtual machine. By default it can also write to the home folder of the person running it, so the risk to their files is real.

**Decision.** The Lab never mounts the socket. A separate Nginx container does, and passes three calls: list containers, start one and stop one. It refuses create, exec, inspect, kill and delete. Only the Lab shares its network.

The Lab adds its own rules. It acts only on `api`, `redis` and `worker` in this Compose project, looks up container ids itself, needs an operator's session, and checks that each request came from this site. It runs one scenario at a time and restores anything it stopped after two minutes.

**Trade-offs.** One more container. The proxy cannot tell projects apart, so the Lab's own allowlist must be right, and it has its own tests. The container list also shows names and labels from other projects.

**Alternatives.** Mounting the socket in the Lab is simpler, but any bug there would give away the machine. A general-purpose socket proxy was considered. Its switches are broader than these three calls and also allow container details, which include environment variables.

This service and its proxy must never be deployed to a shared or public environment. The public demo shows a labelled simulation in the browser instead. A build setting chooses it, so a local failure can never show simulated numbers.
