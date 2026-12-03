FROM node:latest

WORKDIR /usr/src/app
COPY . .


# wget: the Go download. ffmpeg and Chromium: the MP4 export of run videos with the dash overlay
RUN apt-get update && \
    apt-get install -y --no-install-recommends wget ffmpeg chromium fonts-dejavu-core && \
    rm -rf /var/lib/apt/lists/*
ENV CHROME_PATH=/usr/bin/chromium

# Download and install Go
RUN wget -O go.tgz https://golang.org/dl/go1.18.1.linux-amd64.tar.gz && \
    tar -C /usr/local -xzf go.tgz && \
    rm go.tgz

# Set Go environment variables
ENV PATH="$PATH:/usr/local/go/bin"
ENV GOPATH="/go"
ENV GOBIN="/go/bin"

# Navigate to the telemetry directory and run the build script
WORKDIR /usr/src/app/telemetry
RUN ./build

# Navigate back to the root directory
WORKDIR /usr/src/app/web-server
RUN npm install

EXPOSE 3000
EXPOSE 8888
EXPOSE 9999

CMD ["node", "server.js"]
