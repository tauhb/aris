FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssh-server bubblewrap && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /run/sshd /opt/dsh-ssh /workspace \
 && useradd -m -s /bin/bash aris && chown aris:aris /workspace
WORKDIR /opt/dsh-ssh
RUN npm init -y >/dev/null && npm install --omit=dev @deepseek-ai/dsh-ssh@0.2.2-alpha.2 && chmod -R a-w /opt/dsh-ssh
COPY authorized_keys /home/aris/.ssh/authorized_keys
RUN chown -R aris:aris /home/aris/.ssh && chmod 700 /home/aris/.ssh && chmod 600 /home/aris/.ssh/authorized_keys \
 && sed -i 's/#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config \
 && echo 'AllowStreamLocalForwarding yes' >> /etc/ssh/sshd_config
EXPOSE 22
CMD ["/usr/sbin/sshd", "-D", "-e"]
