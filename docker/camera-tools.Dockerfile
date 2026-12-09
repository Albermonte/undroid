# SPDX-License-Identifier: MIT
FROM ubuntu:24.04
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update -q && apt-get install -y -q --no-install-recommends \
      unzip cmake ninja-build python3 clang llvm e2fsprogs \
 && rm -rf /var/lib/apt/lists/*
