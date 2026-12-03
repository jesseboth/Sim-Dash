#!/usr/bin/env bash


PORT=""
IMAGENAME="sim-telemetry"
CONTAINERNAME="${IMAGENAME}-container"

SCRIPT_DIR=$(realpath $(dirname "$0"))
VOLUMES="-v ${SCRIPT_DIR}/web-server/data:/usr/src/app/web-server/data \
         -v ${SCRIPT_DIR}/telemetry/data:/usr/src/app/telemetry/data"

# Video drives, in order of use: the first is the primary drive, the others are fallbacks.
# New videos go to the first drive that is mounted and has free space. Videos are read from all drives.
# Example: VIDEO_DIRS=("/mnt/video" "/mnt/video2/simdash")
# Empty: videos go to telemetry/data/autocross-video (the main drive).
VIDEO_DIRS=()

git update-index --assume-unchanged web-server/data/scale.json
git update-index --assume-unchanged web-server/data/config.json

function help() {
    echo -e "\033[1;34mSim Racing Dash Docker Container:\033[0m"
    echo ""
    echo -e "\033[1;33mArguments:\033[0m"
    echo -e "  \033[1;32mdaemon\033[0m    : Creates container and restarts it at boot"
    echo -e "  \033[1;32mstop\033[0m      : Stops the container"
    echo -e "  \033[1;32mrestart\033[0m   : Restarts the container"
    echo -e "  \033[1;32mlog\033[0m       : Shows Docker logs"
    echo -e "  \033[1;32manimate\033[0m   : Uses a second container with demo animations on port 3001"
    echo -e "  \033[1;32mhelp\033[0m      : Display this help message"
    echo ""
    echo -e "\033[1;33mFlags:\033[0m"
    echo -e "  \033[1;36m-p\033[0m|\033[1;36m--port\033[0m : Change the port the container listens on"
    echo ""
    echo -e "\033[1;33mUsage:\033[0m"
    echo -e "  $0 \033[1;32m[argument argument ...]\033[0m \033[1;36m[flags]\033[0m"
    echo -e ""
    echo -e "  Example: \033[1;32m./docker restart daemon\033[0m \033[1;36m-p 8000\033[0m"
    echo -e "  Example: \033[1;32m./docker animate\033[0m (or \033[1;32m./docker animate stop\033[0m)"
    echo ""
}


function print() {
    printf "\033[1m\033[38;5;27m$1\033[0m"
}

function run() {
    local err=FALSE
    # Start the long-running command in the background
    eval "$@" > /dev/null 2>&1 &
    cmd_pid=$!

    printf "\033[38;5;27m"

    while kill -0 $cmd_pid 2>/dev/null; do
        printf "."
        sleep 1
    done

    if ! wait $cmd_pid > /dev/null 2>&1; then
        printf "\033[0;31mError"
        err=TRUE
    fi

    printf "\033[0m\n"

    if [ $err == TRUE ]; then
        exit 1
    fi
}

BUILD=FALSE
STOP=FALSE
LOG=FALSE
DAEMON=FALSE
ANIMATE=FALSE
if [ ! $# -gt 0 ]; then
    help
    exit 1
fi
while [[ $# -gt 0 ]]; do
    case "$1" in
        -h|--help|help)
            help
            exit 0
        ;;
        stop)
            STOP=TRUE
            shift
        ;;
        restart)
            STOP=TRUE
            BUILD=TRUE
            shift
        ;;
        start)
            BUILD=TRUE
            shift
        ;;
        daemon)
            BUILD=TRUE
            DAEMON=TRUE
            shift
        ;;
        animate)
            ANIMATE=TRUE
            shift
        ;;
        log|logs)
            LOG=TRUE
            shift
        ;;
        -p|--port)
            PORT=$2
            shift
            shift
        ;;
        *)
            echo "Unknown option: $1"
            help
            exit 1
        ;;
    esac
done

# The animate container runs beside the normal one, with its own name and port
ENVS=""
if [ $ANIMATE == TRUE ]; then
    CONTAINERNAME="${IMAGENAME}-animate-container"
    PORT=${PORT:-3001}
    ENVS="-e ANIMATE=1"
    if [ $STOP == FALSE ] && [ $LOG == FALSE ] && [ $BUILD == FALSE ]; then
        BUILD=TRUE
    fi
fi
PORT=${PORT:-3000}
ENVS="$ENVS -e PORT=$PORT"
PORTS="-p 8888:8888 -p $PORT:$PORT -p 9999:9999"

# Video drives: each folder that exists gets mounted at /video/<n> in the container. A folder on the
# drive of / is a mount folder without its drive, unless it has the file .simdash-video: the server
# then does not write to it. A drive that is mounted gets that file.
VIDEO_MARKER=".simdash-video"
VIDEO_ENV=""
function check_video_dirs() {
    local n=0 dir state
    for dir in "${VIDEO_DIRS[@]}"; do
        n=$((n + 1))
        state="ready"
        if [ ! -d "$dir" ]; then
            printf "  \033[0;31mVideo drive %s: %s does not exist: not used\033[0m\n" "$n" "$dir"
            continue
        fi
        if [ ! -e "$dir/$VIDEO_MARKER" ]; then
            if [ "$(findmnt -n -o TARGET -T "$dir")" == "/" ]; then
                state="not mounted (on the drive of /). Mount it, then restart"
            elif ! touch "$dir/$VIDEO_MARKER" 2>/dev/null; then
                state="cannot write"
            fi
        fi
        printf "  Video drive %s: %s: %s\n" "$n" "$dir" "$state"
        VOLUMES="$VOLUMES -v \"$dir\":/video/$n"
        VIDEO_ENV="${VIDEO_ENV:+$VIDEO_ENV:}/video/$n"
    done
    if [ -n "$VIDEO_ENV" ]; then
        ENVS="$ENVS -e AUTOCROSS_VIDEO_DIRS=$VIDEO_ENV"
    fi
}
if [ $BUILD == TRUE ] && [ ${#VIDEO_DIRS[@]} -gt 0 ]; then
    print "Video drives\n"
    check_video_dirs
fi

if [ $STOP == TRUE ]; then
  if docker ps -a --format '{{.Names}}' | grep -q "^${CONTAINERNAME}$"; then
    print "Stopping container"
    run " docker update --restart=no $CONTAINERNAME; docker stop $CONTAINERNAME; docker rm $CONTAINERNAME"
  fi
fi

if [ $BUILD == TRUE ]; then
  if ! docker ps -a --format '{{.Names}}' | grep -q "^${CONTAINERNAME}$"; then
    print "Building container"
    run docker build -t $IMAGENAME .
  fi
fi

if [ $DAEMON == TRUE ]; then
    print "Starting daemon container"
    run docker run -d $PORTS $VOLUMES --network host $ENVS --restart always --name "$CONTAINERNAME" "$IMAGENAME"
    print "\nContainer running on port $PORT\n"
elif [ $BUILD = TRUE ]; then
    print "Starting container"
    run docker run -d $PORTS $VOLUMES --network host $ENVS --name "$CONTAINERNAME" "$IMAGENAME"
    print "\nContainer running on port $PORT\n"
fi

if [ $LOG == TRUE ]; then
    print "Showing logs\n"
    docker logs -f "$CONTAINERNAME"
fi
