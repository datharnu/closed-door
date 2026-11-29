#!/bin/sh
# Run INSIDE a Sprite: one cheap read call per connector through the Sprites gateway.
# Usage: sh smoke-connectors.sh   (connection ids passed as env vars)
G=https://api.sprites.dev/v1/gateway
hit() { printf '%-11s ' "$1"; curl -s -o /tmp/out -w '%{http_code} ' "$2"; head -c 220 /tmp/out | tr '\n' ' '; echo; }
hit ollama     "$G/ollama/$OLLAMA/api/tags"
hit openrouter "$G/openrouter/$OPENROUTER/api/v1/models?limit=1"
hit agentmail  "$G/agentmail/$AGENTMAIL/v0/inboxes"
hit apify      "$G/apify/$APIFY/v2/users/me"
hit github     "$G/github/$GITHUB/user"
hit pinecone   "$G/pinecone/$PINECONE/indexes"
