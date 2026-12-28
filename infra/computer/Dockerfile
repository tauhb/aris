# syntax=docker/dockerfile:1
FROM golang:1.26-bookworm AS hand
WORKDIR /src
COPY machines/hand/go.mod machines/hand/go.sum ./
RUN go mod download
COPY machines/hand/*.go machines/hand/*.js ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o /aris-hand .

FROM debian:bookworm-slim
# Công cụ dòng lệnh (2A), màn hình và Chromium (2B).
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates bash coreutils procps curl git jq unzip zip ripgrep python3 python3-venv \
      pandoc poppler-utils locales tzdata \
      tigervnc-standalone-server fluxbox chromium fonts-noto-core fonts-noto-color-emoji xdotool imagemagick xdg-utils \
 && sed -i 's/# vi_VN.UTF-8/vi_VN.UTF-8/; s/# en_US.UTF-8/en_US.UTF-8/' /etc/locale.gen && locale-gen \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 1000 aris && useradd -m -u 1000 -g 1000 -s /bin/bash aris
# Office (5C): LibreOffice không giao diện (Writer, Calc, Impress), thư viện Python Office, phông tương thích số đo với Calibri/Cambria.
RUN apt-get update && apt-get install -y --no-install-recommends \
      libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui \
      python3-uno python3-docx python3-openpyxl python3-pandas fonts-crosextra-carlito fonts-crosextra-caladea \
 && rm -rf /var/lib/apt/lists/*
# python-pptx không có gói Debian bookworm: venv /opt/aris/py dùng chung gói hệ thống (--system-site-packages).
# /opt/aris/py/bin đứng đầu PATH nên `python3` mặc định là interpreter import được docx, openpyxl, pptx, pandas.
RUN python3 -m venv --system-site-packages /opt/aris/py && /opt/aris/py/bin/pip install --no-cache-dir python-pptx==1.0.2
# aris-hand chạy lệnh bằng `bash -lc`: /etc/profile của Debian đặt lại PATH, nên ENV PATH không tới shell của bot.
# profile.d đưa venv lên đầu PATH cho shell đăng nhập (kiểm thật 09/11: python3 không thấy pptx).
RUN printf 'export PATH=/opt/aris/py/bin:$PATH\n' > /etc/profile.d/aris-py.sh && chmod 644 /etc/profile.d/aris-py.sh
COPY infra/computer/test-office.sh /opt/aris/test-office.sh
# aris-office (GĐ 5): đọc cấu trúc, kiểm gói, sửa định điểm Word/Excel/PowerPoint. -I để tệp docx.py trong thư mục làm việc của bot không che thư viện.
COPY infra/computer/office/aris_office.py infra/computer/office/test_aris_office.py /opt/aris/office/
RUN printf '#!/bin/sh\nexec /opt/aris/py/bin/python3 -I /opt/aris/office/aris_office.py "$@"\n' > /usr/local/bin/aris-office \
 && chmod 755 /usr/local/bin/aris-office && chmod 755 /opt/aris/office && chmod 644 /opt/aris/office/*.py
# Tắt macro: cấu hình mức hệ thống + mẫu hồ sơ cho user mới; test-office.sh kiểm hồ sơ thực của uid 1000.
# Tắt macro ở cấu hình HỆ THỐNG (không phụ thuộc volume home): Debian nạp mọi *.xcd trong /etc/libreoffice/registry
# (share/registry là symlink tới đây); oor:finalized="true" làm hồ sơ người dùng không ghi đè được.
COPY infra/computer/libreoffice/aris-security.xcd /etc/libreoffice/registry/aris-security.xcd
RUN chmod 755 /opt/aris/test-office.sh && chmod 644 /etc/libreoffice/registry/aris-security.xcd
COPY infra/computer/chromium-policy.json /etc/chromium/policies/managed/aris.json
# Cấu hình fluxbox để ngoài home: volume home có từ trước sẽ che file trong image.
RUN mkdir -p /etc/aris/fluxbox && printf 'session.screen0.toolbar.visible: false\nsession.screen0.defaultDeco: NONE\nsession.menuFile: /dev/null\nsession.styleFile: /usr/share/fluxbox/styles/Emerge\n' > /etc/aris/fluxbox/init
COPY --from=hand /aris-hand /usr/local/bin/aris-hand
ENV PATH=/opt/aris/py/bin:$PATH LANG=en_US.UTF-8 TZ=Asia/Ho_Chi_Minh ARIS_ROOT=/home/aris HOME=/home/aris
USER 1000:1000
WORKDIR /home/aris
ENTRYPOINT ["/usr/local/bin/aris-hand"]
