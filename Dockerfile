FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    MUSICDOCK_HOST=0.0.0.0 \
    MUSICDOCK_HOME=/data/state \
    MUSICDOCK_MUSIC_DIR=/data/music

# 安装 ffmpeg（用于 iPhone .m4r 铃声裁剪编码 & FLAC→ALAC 无损转换）
RUN apt-get update -qq \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY pyproject.toml README.md ./
COPY musicdock ./musicdock
COPY web ./web

RUN pip install --upgrade pip && pip install . \
    && mkdir -p /data/state /data/music

VOLUME ["/data"]

EXPOSE 8080

# 兼容 Zeabur (默认 8080) / Railway / Render / Fly.io 注入的动态 PORT 环境变量
CMD ["sh", "-c", "exec python -m musicdock serve --host 0.0.0.0 --port ${PORT:-8080} --no-open"]
