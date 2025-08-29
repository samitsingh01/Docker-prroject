FROM nginx:alpine

# Remove default nginx config
RUN rm /etc/nginx/conf.d/default.conf

# Copy nginx configuration
COPY nginx.conf /etc/nginx/conf.d/

# Copy frontend files
COPY index.html /usr/share/nginx/html/
COPY config.js /usr/share/nginx/html/

# Create a startup script to replace API_HOST at runtime
RUN echo '#!/bin/sh' > /docker-entrypoint.sh && \
    echo 'echo "window.APP_CONFIG = {" > /usr/share/nginx/html/runtime-config.js' >> /docker-entrypoint.sh && \
    echo 'echo "    API_HOST: \"$API_HOST\"," >> /usr/share/nginx/html/runtime-config.js' >> /docker-entrypoint.sh && \
    echo 'echo "    SERVICES: {" >> /usr/share/nginx/html/runtime-config.js' >> /docker-entrypoint.sh && \
    echo 'echo "        USER_PORT: \"3001\"," >> /usr/share/nginx/html/runtime-config.js' >> /docker-entrypoint.sh && \
    echo 'echo "        PRODUCT_PORT: \"3002\"," >> /usr/share/nginx/html/runtime-config.js' >> /docker-entrypoint.sh && \
    echo 'echo "        ORDER_PORT: \"3003\"," >> /usr/share/nginx/html/runtime-config.js' >> /docker-entrypoint.sh && \
    echo 'echo "        AI_PORT: \"3004\"" >> /usr/share/nginx/html/runtime-config.js' >> /docker-entrypoint.sh && \
    echo 'echo "    }" >> /usr/share/nginx/html/runtime-config.js' >> /docker-entrypoint.sh && \
    echo 'echo "};" >> /usr/share/nginx/html/runtime-config.js' >> /docker-entrypoint.sh && \
    echo 'nginx -g "daemon off;"' >> /docker-entrypoint.sh && \
    chmod +x /docker-entrypoint.sh

EXPOSE 80

CMD ["/docker-entrypoint.sh"]