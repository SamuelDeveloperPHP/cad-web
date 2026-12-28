#!/bin/bash
# Publica (e depois atualiza) o CAD-WEB numa VPS Ubuntu que já tem Nginx e certbot atendendo outros sites.
#   sudo bash publicar.sh cad.suaempresa.com.br
# Só cria o que é do CAD: /opt/cad-web, /var/backups/cad-web, o projeto "cadweb" do Docker e o site "cad-web" do
# Nginx. Se o Docker não existir, é instalado pelos pacotes do próprio Ubuntu.
set -euo pipefail

DOMINIO="${1:-}"
REPO="${CADWEB_REPO:-https://github.com/SamuelDeveloperPHP/cad-web.git}"
DIR=/opt/cad-web
WEB_PORT=8480
OPS_PORT=13333
SITE=/etc/nginx/sites-available/cad-web
ATIVO=/etc/nginx/sites-enabled/cad-web
ENV_FILE="$DIR/deploy/vps/.env"

passo() { echo; echo "==> $*"; }
erro() { echo "ERRO: $*" >&2; exit 1; }

[[ "$DOMINIO" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || erro "uso: sudo bash publicar.sh <dominio em minusculas>"
[ "$(id -u)" = 0 ] || erro "rode com sudo"
command -v nginx >/dev/null || erro "este script espera um Nginx ja instalado"
command -v certbot >/dev/null || erro "este script espera o certbot ja instalado"

passo "Conferindo o DNS de $DOMINIO"
IP=$(getent ahostsv4 "$DOMINIO" | awk 'NR==1 {print $1}' || true)
[ -n "$IP" ] || erro "$DOMINIO nao existe no DNS. Crie um registro A apontando para este servidor e espere alguns minutos."
[[ " $(hostname -I) " == *" $IP "* ]] || erro "$DOMINIO aponta para $IP, que nao e este servidor ($(hostname -I))."

# Nenhum outro site deste servidor pode ja responder por este dominio.
# (O grep sai com erro quando uma pasta esta vazia; por isso o resultado e guardado, e nao o codigo de saida.)
OCUPADO=$(grep -lsE "server_name[^;]*[[:space:]]$DOMINIO([[:space:]]|;)" /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf | grep -vxF "$ATIVO" || true)
[ -z "$OCUPADO" ] || erro "outro site do Nginx ja usa $DOMINIO ($OCUPADO); nada foi alterado"
if [ -f "$SITE" ] && ! grep -qE "server_name $DOMINIO;" "$SITE"; then
  erro "$SITE ja existe para outro dominio; ajuste-o ou remova-o antes"
fi

if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  passo "Instalando o Docker (pacotes do Ubuntu)"
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io docker-compose-v2 docker-buildx
  systemctl enable --now docker
fi
command -v git >/dev/null || { apt-get update -qq; apt-get install -y -qq git; }

passo "Baixando o codigo em $DIR"
if [ -d "$DIR/.git" ]; then
  git -C "$DIR" pull --ff-only
else
  git clone --branch main "$REPO" "$DIR"
fi

if [ ! -f "$ENV_FILE" ]; then
  passo "Gerando os segredos em $ENV_FILE"
  segredo() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
  # Porta local ocupada por outro sistema faria o CAD (ou o outro) falhar.
  ESCUTANDO=$(ss -ltnH | awk '{print $4}')
  for porta in $WEB_PORT $OPS_PORT; do
    if grep -qE ":$porta\$" <<<"$ESCUTANDO"; then erro "a porta $porta ja esta em uso neste servidor"; fi
  done
  (
    umask 077
    cat > "$ENV_FILE" <<ENV
# Gerado por publicar.sh. Contem segredos. A senha do banco so vale na primeira subida: nao a troque aqui.
PUBLIC_URL=https://$DOMINIO
WEB_PORT=$WEB_PORT
OPS_PORT=$OPS_PORT
JWT_SECRET=$(segredo)
POSTGRES_PASSWORD=$(segredo)
OPS_TOKEN=$(segredo)
BACKUP_DIR=/var/backups/cad-web
APP_RELEASE=

# E-mail (convites, redefinicao de senha e avisos). Sem SMTP_HOST nada e entregue. Depois de preencher, rode o
# publicar.sh de novo.
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
MAIL_FROM=
OPS_EMAIL=
ENV
  )
fi
mkdir -p /var/backups/cad-web
chmod 700 /var/backups/cad-web

passo "Construindo e subindo os servicos (alguns minutos na primeira vez)"
cd "$DIR"
APP_RELEASE=$(git rev-parse --short HEAD) docker compose -f docker-compose.yml -f deploy/vps/compose.yml --env-file "$ENV_FILE" up -d --build --wait

if [ ! -f "$SITE" ]; then
  passo "Criando o site no Nginx"
  sed -e "s/__DOMINIO__/$DOMINIO/g" -e "s/__PORTA__/$WEB_PORT/g" "$DIR/deploy/vps/nginx-site.conf" > "$SITE"
fi
ln -sfn "$SITE" "$ATIVO"
if ! nginx -t; then
  # Um erro aqui nao pode impedir os outros sites de recarregar.
  rm -f /etc/nginx/sites-enabled/cad-web
  erro "o Nginx recusou a configuracao; o site do CAD foi desativado e os demais seguem como estavam"
fi
systemctl reload nginx

if ! grep -q "ssl_certificate " "$SITE"; then
  passo "Pedindo o certificado HTTPS (o certbot pode fazer perguntas)"
  certbot --nginx -d "$DOMINIO" --redirect
fi

passo "Conferindo"
curl -fsS -o /dev/null "https://$DOMINIO/app/" || erro "https://$DOMINIO/app/ nao respondeu"
echo
echo "Publicado em https://$DOMINIO"
echo "Segredos e e-mail: $ENV_FILE    Copias do banco: /var/backups/cad-web"
