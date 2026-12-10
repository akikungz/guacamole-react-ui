FROM alpine:3.20

# Minimal X11 desktop exposed over VNC for testing the Guacamole client.
RUN apk add --no-cache xvfb x11vnc fluxbox xterm font-dejavu bash xclip \
 && adduser -D -s /bin/bash demo

COPY start.sh /usr/local/bin/start.sh
RUN chmod +x /usr/local/bin/start.sh

USER demo
WORKDIR /home/demo
ENV DISPLAY=:0 \
    RESOLUTION=1280x800x24 \
    VNC_PASSWORD=demo

EXPOSE 5900
CMD ["/usr/local/bin/start.sh"]
