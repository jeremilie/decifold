# Isolated security regression environment

The provided run uses an offline, read-only Linux container with a 512 MiB memory cap, one CPU, 64-process cap, 64 MiB scratch filesystem, 4 MiB per-file cap and 90-second wall limit. Environment variables are explicitly allowlisted. No host home, credentials, Docker socket or live Atlassian service is exposed. The tests use synthetic principals and SDK fixtures.

## Prepare the environment

1. Provide an approved Linux container runtime. Docker or Podman must already be installed and its VM running. Installation and any organizational licensing decision belong to the account holder. Do not activate paid cloud resources.
2. From the decifold repository, build the dependency-only image using the pinned lockfile. This preparation step requires registry access. Package lifecycle scripts are disabled.

```sh
docker build --file test/isolation/Dockerfile --tag decifold-isolated-tests:local .
```

3. Record the resolved image identity.

```sh
docker image inspect decifold-isolated-tests:local --format '{{.Id}}'
```

4. Run the isolated regression. For Podman, substitute podman during preparation and set DECIFOLD_CONTAINER_RUNTIME=podman during execution.

```sh
./test/isolation/run.sh
```

5. Retain the exit status, test totals, image ID, source hashes, runtime version and timestamp. The fixture test output is evidence only after successful execution. On 8 December 2026 the full 125-test suite passed in Docker 29.10.1, Linux ARM64. That historical run used the unchanged recorded runtime source. Internal handoffs and raw hosted evidence are excluded from this public snapshot; re-run the fixtures in your own isolated environment rather than treating the historical result as verification of a new clone.

The current host node_modules symlink points to /work/commitflow-security-candidate/node_modules inside this image. If distributing a source copy without the symlink, create that symlink in a disposable staging copy before mounting it read-only. Do not change the dependency image or add network access during the actual tests.
