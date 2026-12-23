# Intelligent Command Center (OSS)

Open-source intelligent command center for cloud application management built on Platformatic Runtime.

## Overview

The Intelligent Command Center provides a comprehensive platform for managing and monitoring cloud applications with intelligent features including:

- **Application Management** - Deploy and manage applications across Kubernetes environments
- **Monitoring & Metrics** - Real-time performance monitoring and health checks
- **User Management** - Secure authentication and user management system
- **Service Discovery** - Automatic discovery and management of microservices
- **Pod Management** - Kubernetes pod monitoring and resource allocation

## Architecture

This is a microservices application built on [Platformatic Runtime](https://docs.platformatic.dev/) with:

- **main** - API gateway/composer that routes to all services
- **frontend** - React SPA for the user interface
- **control-plane** - Core application management and K8s integration
- **user-manager** - Authentication & user management (OAuth2, sessions)

## Requirements

- Node.js >= v20.18.0 
- Docker and Docker Compose
- Kubernetes cluster (for deployment)
- PostgreSQL database
- pnpm package manager

## Quick Start

### 1. Install Dependencies

```bash
pnpm install
```

### 2. Configure the Environment

```bash
cp .env.sample .env
```

The sample holds a session key for local development. Anywhere else, set
`PLT_USER_MANAGER_SESSION_SECRET_KEY` to a key of your own:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

### 3. Configure the Login

The sample enables the demo login: the
"Demo Login" button logs in as `demo@platformatic.dev`, which
`PLT_USER_MANAGER_SUPER_ADMIN_EMAIL` makes a super-admin. Anyone who can reach
ICC can use it, so keep it to local trials.

To log in with GitHub or Google instead:

- create an OAuth app at the provider and set its client id and secret
  (`PLT_GITHUB_OAUTH_CLIENT_ID` and `PLT_GITHUB_OAUTH_CLIENT_SECRET`, or the
  `PLT_GOOGLE_OAUTH_*` ones). The callback URL of the GitHub app is
  `<PLT_MAIN_URL>/api/login/github/callback`
- replace `demo` in `VITE_SUPPORTED_LOGINS` with the providers to show on the
  login page (`github`, `google` or `github,google`)
- set `PLT_USER_MANAGER_SUPER_ADMIN_EMAIL` to the email of your account at the
  provider: it becomes the first super-admin

Other people log in once a super-admin invites them from Settings > Users and
gives them the `Admin` or `Viewer` role. See
[docs/teams-and-permissions.md](docs/teams-and-permissions.md).

### 4. Start Databases

```bash
docker-compose --env-file /dev/null up -d
```

### 5. Start the Application

```bash
# Development mode
pnpm dev

# Production mode
pnpm start
```

The application will be available at `http://localhost:3042`

## Features

### Core Features (Open Source)

- **Application Lifecycle Management**: Deploy, update, and manage applications
- **Real-time Monitoring**: Track application health and performance
- **User Authentication**: Secure OAuth2-based authentication
- **Service Management**: Discover and manage microservices
- **Pod Monitoring**: Track Kubernetes pods and resource usage
- **Deployment History**: Track application deployments and changes

### Development

```bash
# Run tests
pnpm test

# Lint code
pnpm lint

# Build application
pnpm build

# Clean dependencies
pnpm clean
```

## Docker

Build and run with Docker:

```bash
# Build image
docker build -t intelligent-command-center .

# Run container
docker run -p 3042:3042 intelligent-command-center
```

## Contributing

We welcome contributions! Please see our [Contributing Guide](CONTRIBUTING.md) for details.

## License

Licensed under the Apache License, Version 2.0. See [LICENSE](LICENSE) for the full license text.

## Support

- 📖 [Documentation](https://github.com/platformatic/intelligent-command-center/wiki)
- 🐛 [Issue Tracker](https://github.com/platformatic/intelligent-command-center/issues)
- 💬 [Discussions](https://github.com/platformatic/intelligent-command-center/discussions)

---

Built with ❤️ by the [Platformatic](https://platformatic.dev) team.
