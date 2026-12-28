# NC4 (chưa dựng thử trong repo): dịch vụ nghe tin thoại (whisper.cpp server). Chỉ nghe trong mạng nội bộ của stack.
FROM debian:12-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake git ca-certificates && rm -rf /var/lib/apt/lists/*
ARG WHISPER_REF=v1.7.5
RUN git clone --depth 1 --branch ${WHISPER_REF} https://github.com/ggml-org/whisper.cpp /src && cmake -S /src -B /src/build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF && cmake --build /src/build -j --target whisper-server

FROM debian:12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl libgomp1 && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/build/bin/whisper-server /usr/local/bin/whisper-server
VOLUME /models
# Mô hình tải một lần vào volume /models (xem README); server chỉ nghe trong mạng nội bộ của stack.
USER 65534:65534
CMD ["whisper-server", "--host", "0.0.0.0", "--port", "8080", "-m", "/models/ggml-large-v3-turbo-q5_0.bin", "-l", "vi", "--convert", "-t", "4"]
