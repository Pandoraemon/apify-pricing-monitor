FROM apify/actor-node:20

COPY package.json ./

RUN npm --version \
    && npm install --omit=dev --no-audit --no-fund \
    && echo "Installed NPM packages:" \
    && (npm list --omit=dev --all || true)

COPY . ./

CMD ["npm", "start"]
