#!/bin/bash

# Universal Microservices Startup Script
# This script automatically detects the current machine's IP and configures all services

set -e  # Exit on any error

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Function to print colored output
print_status() {
    echo -e "${GREEN}[INFO]${NC} $1"
}

print_warning() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

print_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

print_header() {
    echo -e "${BLUE}================================${NC}"
    echo -e "${BLUE} $1${NC}"
    echo -e "${BLUE}================================${NC}"
}

# Function to detect local IP address
detect_ip() {
    local ip=""
    
    # Try different methods to get local IP
    if command -v ip &> /dev/null; then
        # Linux method
        ip=$(ip route get 1.1.1.1 2>/dev/null | awk '{print $7}' | head -n1)
    elif command -v ifconfig &> /dev/null; then
        # macOS/BSD method
        ip=$(ifconfig | grep -E "inet.*broadcast" | awk '{print $2}' | head -n1)
    elif command -v hostname &> /dev/null; then
        # Fallback method
        ip=$(hostname -I 2>/dev/null | awk '{print $1}')
    fi
    
    # If still no IP, try alternative methods
    if [[ -z "$ip" ]]; then
        # Try to get IP from route table
        ip=$(route get default 2>/dev/null | grep interface | awk '{print $2}' | xargs ifconfig 2>/dev/null | grep "inet " | awk '{print $2}' | head -n1)
    fi
    
    # Final fallback to localhost
    if [[ -z "$ip" ]]; then
        ip="127.0.0.1"
        print_warning "Could not detect local IP, using localhost"
    fi
    
    echo "$ip"
}

# Function to check if a port is available
check_port() {
    local port=$1
    if command -v nc &> /dev/null; then
        nc -z localhost $port 2>/dev/null && return 1 || return 0
    elif command -v telnet &> /dev/null; then
        timeout 1 telnet localhost $port &>/dev/null && return 1 || return 0
    else
        # Fallback: try to bind to the port
        (echo >/dev/tcp/localhost/$port) &>/dev/null && return 1 || return 0
    fi
}

# Function to wait for service to be ready
wait_for_service() {
    local name=$1
    local port=$2
    local max_attempts=30
    local attempt=1
    
    print_status "Waiting for $name to be ready on port $port..."
    
    while [ $attempt -le $max_attempts ]; do
        if check_port $port; then
            sleep 2
            ((attempt++))
            printf "."
        else
            echo ""
            print_status "$name is ready!"
            return 0
        fi
    done
    
    echo ""
    print_error "$name failed to start on port $port"
    return 1
}

# Function to create environment file
create_env_file() {
    local host_ip=$1
    
    print_status "Creating .env file with IP: $host_ip"
    
    cat > .env << EOF
# Auto-generated environment configuration
# Generated on: $(date)
# Host IP: $host_ip

# Database Configuration
DB_HOST=localhost
DB_USER=postgres
DB_PASSWORD=password123

# Service Ports
USER_SERVICE_PORT=3001
PRODUCT_SERVICE_PORT=3002
ORDER_SERVICE_PORT=3003
AI_SERVICE_PORT=3004

# Database Ports
USER_DB_PORT=5432
PRODUCT_DB_PORT=5433
ORDER_DB_PORT=5434

# Service Discovery
SERVICE_HOST=0.0.0.0
API_HOST=$host_ip

# AI Service Configuration (pulled from .env)
cat <<EOF > ai-service.env
AWS_REGION=us-east-1
AWS_ACCESS_KEY_ID="your-key-here"
AWS_SECRET_ACCESS_KEY="you_key"
NODE_ENV=development

# CORS Configuration
ALLOWED_ORIGINS=http://localhost:3000,http://localhost:8080,http://127.0.0.1:3000,http://$host_ip:8080,http://$host_ip:3000
EOF
    
    print_status "Environment file created successfully"
}

# Function to update frontend configuration
update_frontend_config() {
    local host_ip=$1
    
    print_status "Updating frontend configuration..."
    
    # Create a JavaScript config file that the frontend can load
    mkdir -p frontend
    cat > frontend/config.js << EOF
// Auto-generated frontend configuration
window.APP_CONFIG = {
    API_HOST: '$host_ip',
    SERVICES: {
        USER_PORT: '3001',
        PRODUCT_PORT: '3002',
        ORDER_PORT: '3003',
        AI_PORT: '3004'
    },
    GENERATED_AT: '$(date)',
    BASE_URL: 'http://$host_ip'
};
EOF
    
    print_status "Frontend configuration updated"
}

# Function to start databases
start_databases() {
    print_header "Starting Database Services"
    
    if ! command -v docker-compose &> /dev/null; then
        print_error "docker-compose is required but not installed"
        exit 1
    fi
    
    cd databases
    print_status "Starting PostgreSQL databases..."
    docker-compose up -d
    
    # Wait for databases to be ready
    print_status "Waiting for databases to initialize..."
    sleep 10
    
    cd ..
    print_status "Databases started successfully"
}

# Function to install dependencies
install_dependencies() {
    print_header "Installing Dependencies"
    
    # Install root dependencies
    if [ -f "package.json" ]; then
        print_status "Installing root dependencies..."
        npm install
    fi
    
    # Install service dependencies
    for service in user-service product-service order-service ai-service; do
        if [ -d "$service" ]; then
            print_status "Installing dependencies for $service..."
            cd "$service"
            npm install
            cd ..
        fi
    done
}

# Function to start services
start_services() {
    print_header "Starting Microservices"
    
    # Array to store background process PIDs
    declare -a pids=()
    
    # Start each service in background
    services=("user-service:3001" "product-service:3002" "order-service:3003" "ai-service:3004")
    
    for service_info in "${services[@]}"; do
        IFS=':' read -r service port <<< "$service_info"
        
        if [ -d "$service" ]; then
            print_status "Starting $service on port $port..."
            cd "$service"
            
            # Start service in background and capture PID
            node server.js > "../logs/${service}.log" 2>&1 &
            local pid=$!
            pids+=($pid)
            
            # Store PID for later cleanup
            echo $pid > "../logs/${service}.pid"
            
            cd ..
            
            # Wait a moment before starting next service
            sleep 2
        else
            print_warning "$service directory not found, skipping..."
        fi
    done
    
    # Wait for services to be ready
    for service_info in "${services[@]}"; do
        IFS=':' read -r service port <<< "$service_info"
        if [ -d "$service" ]; then
            wait_for_service "$service" "$port"
        fi
    done
    
    print_status "All services started successfully!"
    return 0
}

# Function to create logs directory
create_logs_directory() {
    mkdir -p logs
    print_status "Logs directory created"
}

# Function to start frontend server
start_frontend() {
    print_header "Starting Frontend Server"
    
    if [ -f "frontend/index.html" ]; then
        cd frontend
        
        # Simple HTTP server using Python or Node.js
        if command -v python3 &> /dev/null; then
            print_status "Starting frontend with Python HTTP server on port 8080..."
            python3 -m http.server 8080 > ../logs/frontend.log 2>&1 &
            echo $! > ../logs/frontend.pid
        elif command -v python &> /dev/null; then
            print_status "Starting frontend with Python HTTP server on port 8080..."
            python -m SimpleHTTPServer 8080 > ../logs/frontend.log 2>&1 &
            echo $! > ../logs/frontend.pid
        elif command -v node &> /dev/null; then
            # Install and use a simple Node.js HTTP server
            if ! command -v http-server &> /dev/null; then
                print_status "Installing http-server..."
                npm install -g http-server
            fi
            print_status "Starting frontend with http-server on port 8080..."
            http-server -p 8080 -c-1 > ../logs/frontend.log 2>&1 &
            echo $! > ../logs/frontend.pid
        else
            print_warning "No suitable HTTP server found. Please serve frontend manually."
            cd ..
            return 1
        fi
        
        cd ..
        wait_for_service "Frontend" 8080
        return 0
    else
        print_error "Frontend files not found"
        return 1
    fi
}

# Function to show service status
show_status() {
    print_header "Service Status"
    local host_ip=$(detect_ip)
    
    echo "Host IP: $host_ip"
    echo ""
    echo "Services:"
    echo "  Frontend:        http://$host_ip:8080"
    echo "  User Service:    http://$host_ip:3001"
    echo "  Product Service: http://$host_ip:3002"
    echo "  Order Service:   http://$host_ip:3003"
    echo "  AI Service:      http://$host_ip:3004"
    echo ""
    echo "Health Checks:"
    
    services=("Frontend:8080" "User:3001" "Product:3002" "Order:3003" "AI:3004")
    for service_info in "${services[@]}"; do
        IFS=':' read -r name port <<< "$service_info"
        if check_port "$port"; then
            echo "  $name: OFFLINE"
        else
            echo "  $name: ONLINE"
        fi
    done
    
    echo ""
    echo "Logs available in ./logs/ directory"
}

# Function to stop all services
stop_services() {
    print_header "Stopping All Services"
    
    # Stop services using PID files
    for pidfile in logs/*.pid; do
        if [ -f "$pidfile" ]; then
            local pid=$(cat "$pidfile")
            local service=$(basename "$pidfile" .pid)
            
            if kill -0 "$pid" 2>/dev/null; then
                print_status "Stopping $service (PID: $pid)..."
                kill "$pid"
                sleep 2
                
                # Force kill if still running
                if kill -0 "$pid" 2>/dev/null; then
                    print_warning "Force stopping $service..."
                    kill -9 "$pid"
                fi
            fi
            
            rm "$pidfile"
        fi
    done
    
    # Stop databases
    if [ -d "databases" ]; then
        print_status "Stopping databases..."
        cd databases
        docker-compose down
        cd ..
    fi
    
    print_status "All services stopped"
}

# Function to clean up
cleanup() {
    print_header "Cleaning Up"
    
    # Remove log files
    rm -rf logs/*.log
    print_status "Log files cleared"
    
    # Remove PID files
    rm -rf logs/*.pid
    print_status "PID files cleared"
    
    # Remove generated config files
    rm -f frontend/config.js
    print_status "Generated config files removed"
}

# Function to show help
show_help() {
    echo "Microservices Management Script"
    echo ""
    echo "Usage: $0 [COMMAND]"
    echo ""
    echo "Commands:"
    echo "  start     Start all services (default)"
    echo "  stop      Stop all services"
    echo "  restart   Restart all services"
    echo "  status    Show service status"
    echo "  logs      Show logs for all services"
    echo "  clean     Clean up log and config files"
    echo "  help      Show this help message"
    echo ""
    echo "Environment Variables:"
    echo "  AWS_ACCESS_KEY_ID     AWS Access Key for AI service"
    echo "  AWS_SECRET_ACCESS_KEY AWS Secret Key for AI service"
    echo ""
    echo "Examples:"
    echo "  $0                    # Start all services"
    echo "  $0 start              # Start all services"
    echo "  $0 stop               # Stop all services"
    echo "  $0 status             # Check service status"
}

# Function to show logs
show_logs() {
    print_header "Service Logs"
    
    if [ ! -d "logs" ]; then
        print_warning "No logs directory found"
        return
    fi
    
    for logfile in logs/*.log; do
        if [ -f "$logfile" ]; then
            local service=$(basename "$logfile" .log)
            echo ""
            echo "=== $service ==="
            tail -20 "$logfile"
        fi
    done
}

# Main execution
main() {
    local command=${1:-start}
    
    case $command in
        "start")
            create_logs_directory
            local host_ip=$(detect_ip)
            print_status "Detected Host IP: $host_ip"
            
            create_env_file "$host_ip"
            update_frontend_config "$host_ip"
            
            start_databases
            install_dependencies
            start_services
            start_frontend
            
            show_status
            
            print_header "Startup Complete!"
            echo "Access your application at: http://$host_ip:8080"
            echo ""
            echo "To stop all services, run: $0 stop"
            ;;
            
        "stop")
            stop_services
            ;;
            
        "restart")
            stop_services
            sleep 3
            main "start"
            ;;
            
        "status")
            show_status
            ;;
            
        "logs")
            show_logs
            ;;
            
        "clean")
            cleanup
            ;;
            
        "help"|"-h"|"--help")
            show_help
            ;;
            
        *)
            print_error "Unknown command: $command"
            show_help
            exit 1
            ;;
    esac
}

# Trap signals for graceful shutdown
trap 'print_warning "Received interrupt signal, stopping services..."; stop_services; exit 0' INT TERM

# Run main function
main "$@"
