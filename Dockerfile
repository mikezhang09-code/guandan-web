FROM node:22-alpine
WORKDIR /app
COPY . .
EXPOSE 8080
CMD ["sh", "-c", "node server/index.js --port ${PORT:-8080} --host 0.0.0.0"]
