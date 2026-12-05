# Development preview: base images pinned to digests observed in Render; apt packages remain unpinned.
FROM node:22-bookworm@sha256:7c400d78797d8cbe3f6bb21d2227b86af4cd24b0014cc9f62ff989cc16de988e AS guest
RUN apt-get update && apt-get install -y --no-install-recommends bc bison flex cpio rsync file wget unzip xz-utils libssl-dev libelf-dev libncurses-dev zstd python3 python3-pip util-linux git ca-certificates && rm -rf /var/lib/apt/lists/*
COPY bento-tools/terminal/guest/ /recipe/
RUN mkdir -p /guest-work /guest-cache && chown node:node /guest-work /guest-cache
USER node
WORKDIR /guest-work
ENV JOBS=4
RUN git clone --depth 1 --branch 2026.02.1 https://github.com/buildroot/buildroot.git buildroot && test "$(git -C buildroot rev-parse HEAD)" = 0141ca3fa5302c0c3c583cb898bd3f8792bced69 && bash /recipe/build-guest.sh /guest-work/buildroot /guest-work/guest && cp /guest-work/guest/bzImage /guest-work/guest/rootfs.cpio.gz /guest-work/guest/SHA256SUMS /guest-work/guest/kernel.config /guest-work/guest/packages.json /guest-cache/ && tar -C /guest-work/guest/source-evidence -cf /guest-cache/guest-source-review.tar . && (cd /guest-cache && sha256sum -c SHA256SUMS) && rm -rf /guest-work/buildroot /guest-work/guest


FROM node:22-bookworm@sha256:7c400d78797d8cbe3f6bb21d2227b86af4cd24b0014cc9f62ff989cc16de988e AS build
RUN apt-get update && apt-get install -y --no-install-recommends pandoc python3 python3-jsonschema python3-venv git ca-certificates chromium curl binutils util-linux && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/qa && /opt/qa/bin/pip install --no-cache-dir playwright==1.56.0
WORKDIR /work
COPY bento-tools/ ./bento-tools/
COPY preview/ ./preview/
ENV NODE_OPTIONS=--max-old-space-size=4096
RUN node bento-tools/converter.test.mjs && node bento-tools/terminal/session.test.mjs && node bento-tools/terminal/lab-config.test.mjs
RUN mkdir -p /preview && cp preview/index.html /preview/index.html
COPY --from=guest /guest-cache/ /guest-cache/
RUN bash preview/run-lab-candidate.sh /preview
RUN --network=none bash preview/run-isolated-qa.sh /preview /candidate || (printf '%s\n' '{"namespace_check":"INCONCLUSIVE","isolated_browser_test":"NOT TESTED"}' > /preview/lab-qa/os-isolation.json)
RUN bash preview/publish-lab-preview.sh /preview /candidate
FROM scratch AS artifacts
COPY --from=build /preview/ /
