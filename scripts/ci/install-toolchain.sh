#!/usr/bin/env bash
# Installs pinned, checksum-verified tools in a CircleCI Linux job. Usage: install-toolchain.sh php node flutter
set -euo pipefail
for tool in "$@"; do
  case "$tool" in
    php)
      sudo apt-get update -qq
      sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
        php8.3-cli php8.3-pgsql php8.3-mysql php8.3-mbstring php8.3-xml php8.3-curl php8.3-zip php8.3-intl php8.3-bcmath unzip > /tmp/apt-php.log
      for ext in pdo_pgsql pdo_mysql; do php -m | grep -qx "$ext" || { echo "$ext missing"; exit 1; }; done
      curl -fsSLo /tmp/composer.phar https://getcomposer.org/download/2.11.2/composer.phar
      echo "dd158c0afd41d15fac89e1b4e47b5d42911fe316c3687cd5edac98319b25d028  /tmp/composer.phar" | sha256sum -c -
      sudo install -m 755 /tmp/composer.phar /usr/local/bin/composer
      php -v | head -1; composer --version
      ;;
    node)
      if node --version 2>/dev/null | grep -qx v22.23.4; then continue; fi
      NODE=node-v22.23.4-linux-x64
      curl -fsSLo /tmp/node.tar.gz "https://nodejs.org/dist/v22.23.4/${NODE}.tar.gz"
      echo "b8492284c76a54baf58d61668dd0e41ee0fc98adabf9503d30f05d08f55b4406  /tmp/node.tar.gz" | sha256sum -c -
      sudo tar -xzf /tmp/node.tar.gz -C /usr/local --strip-components=1
      node --version
      ;;
    flutter)
      # The tag pins the source; Flutter downloads its own Dart SDK and checks it.
      git clone --quiet --depth 1 --branch 3.44.0 https://github.com/flutter/flutter.git "$HOME/flutter"
      echo "export PATH=\"$HOME/flutter/bin:\$PATH\"" >> "$BASH_ENV"
      "$HOME/flutter/bin/flutter" --version
      ;;
    *) echo "unknown tool $tool"; exit 2 ;;
  esac
done
