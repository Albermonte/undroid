# Tools for docker/microg/build.sh: Java (apktool), apksigner, Python, e2fsprogs, rsync.
FROM eclipse-temurin:21-jdk
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
	&& apt-get install -y --no-install-recommends apksigner python3 e2fsprogs rsync unzip \
	&& rm -rf /var/lib/apt/lists/*
