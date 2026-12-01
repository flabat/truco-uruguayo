#!/usr/bin/env python3
"""Publicación de versiones de main. systemd serializa ejecuciones y conserva su registro.

Producción sigue la etiqueta anotada vX.Y.Z más alta cuyo commit está en main. Un merge sin
etiqueta no cambia nada. Volver atrás es etiquetar el commit anterior con una versión más alta.
`npm run vps` (scripts/vps.py) publica otras ramas y comparte el candado y el archivo STATE/manual."""
import base64
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import urllib.error
import urllib.request

REPO = "flabat/truco-uruguayo"
REMOTE = f"https://github.com/{REPO}.git"
ROOT = Path("/opt/truco-oriental")
RELEASES = ROOT / "automaticas"
STATE = Path("/var/lib/truco-deploy")
CONFIG = Path("/etc/truco-oriental/production.env")
PROJECT = "truco-produccion"
SHA = re.compile(r"[0-9a-f]{40}")
# Sólo etiquetas anotadas (su mensaje es la línea de cambios): ls-remote las lista con «^{}».
VERSION = re.compile(r"refs/tags/(v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*))\^\{\}")
# Estado de commit que publica quien verificó localmente (CHECK_STACK=1 npm run check).
LOCAL_CHECK = "verificado-local"
# En production.env, "1" publica la versión sin esperar verificación (el VPS es un entorno de desarrollo).
SKIP_GATE = "DESPLIEGUE_SIN_VERIFICAR"
# STATE/manual lo escribe `npm run vps`: "<versión desplazada> <publicación manual>". El
# temporizador no reemplaza esa publicación hasta que haya otra versión.
MANUAL = "manual"
# STATE/version: "<etiqueta> <commit>" de lo que corre. `npm run vps` la borra.
APPLIED = "version"
# STATE/preparada: "<etiqueta> <commit>" de las imágenes de `staged`.
PREPARED = "preparada"
# systemd ejecuta estas copias, instaladas a mano (docs/produccion.md), y no las de la versión publicada.
INSTALLED = {
    "infra/despliegue/desplegar.py": Path("/usr/local/lib/truco-oriental/desplegar.py"),
    "infra/despliegue/truco-deploy.service": Path("/etc/systemd/system/truco-deploy.service"),
    "infra/despliegue/truco-deploy.timer": Path("/etc/systemd/system/truco-deploy.timer"),
}
REINSTALL = (
    "install -Dm755 infra/despliegue/desplegar.py /usr/local/lib/truco-oriental/desplegar.py",
    "install -m644 infra/despliegue/truco-deploy.service infra/despliegue/truco-deploy.timer /etc/systemd/system/",
    "systemctl daemon-reload",
)


def run(*args, **kwargs):
    return subprocess.run(args, check=True, text=True, **kwargs)


def github_token():
    path = Path(os.environ["CREDENTIALS_DIRECTORY"]) / "github-read-token"
    token = path.read_text(encoding="ascii").strip()
    if not token or any(char.isspace() for char in token):
        raise ValueError("Credencial de GitHub vacía o inválida")
    return token


def github_git(*args, **kwargs):
    basic = base64.b64encode(f"x-access-token:{github_token()}".encode()).decode("ascii")
    env = dict(os.environ, TRUCO_GIT_AUTH=f"Authorization: Basic {basic}", GIT_TERMINAL_PROMPT="0")
    return run("git", f"--config-env=http.{REMOTE}.extraHeader=TRUCO_GIT_AUTH",
               "-c", "http.followRedirects=false", "-c", "credential.helper=", *args, env=env, **kwargs)


def latest_version(listing):
    """(etiqueta, commit) de la versión anotada más alta en una salida de `git ls-remote`, o None."""
    versions = {}
    for line in listing.splitlines():
        parts = line.split()
        match = len(parts) == 2 and SHA.fullmatch(parts[0]) and VERSION.fullmatch(parts[1])
        if match:
            versions[match.group(1)] = (tuple(map(int, match.group(2, 3, 4))), parts[0])
    if not versions:
        return None
    tag = max(versions, key=lambda name: versions[name][0])
    return tag, versions[tag][1]


def published_version():
    """La versión que corresponde a producción: (etiqueta, commit), o None si todavía no hay."""
    listing = github_git("ls-remote", REMOTE, "refs/heads/main", "refs/tags/v*", capture_output=True).stdout
    heads = [line.split() for line in listing.splitlines() if line.endswith("\trefs/heads/main")]
    if len(heads) != 1 or len(heads[0]) != 2 or not SHA.fullmatch(heads[0][0]):
        raise ValueError("Respuesta inesperada para main")
    version = latest_version(listing)
    if version is None:
        return None
    tag, sha = version
    # «ahead» o «identical»: el commit etiquetado es antecesor de main (o main mismo).
    status = github_api(f"compare/{sha}...{heads[0][0]}?per_page=1")["status"]
    if status not in ("ahead", "identical"):
        raise ValueError(f"{tag} apunta a {sha}, que no está en main ({status}); producción sigue igual")
    return version


def read_state(name):
    try:
        return (STATE / name).read_text().strip()
    except FileNotFoundError:
        return None


def write_state(name, text):
    tmp = STATE / (name + ".next")
    tmp.write_text(text + "\n")
    tmp.replace(STATE / name)


def github_api(path):
    req = urllib.request.Request(f"https://api.github.com/repos/{REPO}/{path}", headers={"User-Agent": "truco-deploy"})
    req.add_unredirected_header("Authorization", f"Bearer {github_token()}")
    with urllib.request.urlopen(req, timeout=20) as response:
        return json.load(response)


def config_value(name):
    # Lectura mínima del dotenv de Compose: NOMBRE=valor, con comillas opcionales.
    try:
        lines = CONFIG.read_text().splitlines()
    except FileNotFoundError:
        return None
    value = None
    for line in lines:
        match = re.fullmatch(rf"\s*(?:export\s+)?{name}\s*=\s*(.*?)\s*", line)
        if match:
            value = match.group(1)
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
                value = value[1:-1]
    return value


def locally_verified(sha):
    # El token necesita "Commit statuses: Read". Sin ese permiso se sigue con el workflow.
    try:
        statuses = github_api(f"commits/{sha}/statuses?per_page=100")
    except urllib.error.HTTPError as error:
        error.close()
        print(f"No se pudo leer el estado {LOCAL_CHECK}: HTTP {error.code}", flush=True)
        return False
    # GitHub devuelve primero el más reciente: sólo cuenta el último de ese contexto.
    last = next((status for status in statuses if status.get("context") == LOCAL_CHECK), None)
    return last is not None and last.get("state") == "success"


def workflow_verified(sha):
    runs = github_api(f"actions/workflows/check.yml/runs?branch=main&event=push&head_sha={sha}&per_page=1")["workflow_runs"]
    if not runs:
        return False
    last = runs[0]
    return (last["head_sha"] == sha and last["event"] == "push" and last["head_branch"] == "main"
            and last["status"] == "completed" and last["conclusion"] == "success")


def verified(sha):
    if config_value(SKIP_GATE) == "1":
        print(f"{SKIP_GATE}=1: publicando main {sha} sin verificación", flush=True)
        return True
    return locally_verified(sha) or workflow_verified(sha)


def manual_release(tag):
    """Publicación de `npm run vps` mientras la versión que desplazó siga siendo la más alta."""
    try:
        displaced, release = (STATE / MANUAL).read_text().split()
    except (FileNotFoundError, ValueError):
        return None
    return release if displaced == tag else None


def build_date():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def compose(sha, *command, build_only=False, without_backup=False, tag=None, **kwargs):
    directory = RELEASES / sha
    env = dict(os.environ, TRUCO_RELEASE=sha)
    if tag:
        # Lo que publica GET /api/version (paquetes/cliente/src/version.ts).
        env.update(TRUCO_ETIQUETA=tag, TRUCO_RAMA="main", TRUCO_FECHA=build_date(), TRUCO_SUCIO="0")
    if build_only:
        env.update(SITE_HOST="staging.invalid", RESTIC_REPOSITORY="rest:https://backup.invalid/", RESTIC_PASSWORD="unused")
    elif without_backup:
        # Compose interpola todos los servicios aunque sólo se arranquen los del juego.
        # El dispositivo impide que restic pueda escribir un repositorio por accidente.
        env.update(RESTIC_REPOSITORY="/dev/null", RESTIC_PASSWORD="unused")
    return run("docker", "compose", "-p", PROJECT, "--env-file", CONFIG,
               "-f", directory / "compose.production.yaml",
               "-f", directory / "infra/despliegue/imagenes.yaml", *command, env=env, **kwargs)


def point(name, directory):
    tmp = ROOT / (name + ".next")
    tmp.unlink(missing_ok=True)
    tmp.symlink_to(directory)
    tmp.replace(ROOT / name)


def stage(tag, sha):
    directory = RELEASES / sha
    if not directory.exists():
        cache = STATE / "repo.git"
        run("git", "init", "--bare", "-q", cache)
        git = ["git", "--git-dir", cache]
        github_git("--git-dir", cache, "fetch", "--quiet", "--no-tags", "--depth=1", REMOTE, f"refs/tags/{tag}")
        if run(*git, "rev-parse", "FETCH_HEAD^{commit}", capture_output=True).stdout.strip() != sha:
            return False
        with tempfile.TemporaryDirectory(dir=RELEASES) as tmp:
            archive = Path(tmp) / "main.tar"
            run(*git, "archive", "--output", archive, sha)
            tree = Path(tmp) / "src"
            tree.mkdir()
            run("tar", "-xf", archive, "-C", tree)
            tree.rename(directory)
    # Otra etiqueta sobre el mismo commit también se reconstruye: la API graba su etiqueta.
    if (ROOT / "staged").resolve() != directory or read_state(PREPARED) != f"{tag} {sha}":
        compose(sha, "build", build_only=True, tag=tag)
        # Sin lista, Compose baja las imágenes ajenas de los servicios habilitados: PostgreSQL y,
        # con COMPOSE_PROFILES=voz, LiveKit. Así una descarga lenta no demora el cambio de versión.
        compose(sha, "pull", "--ignore-buildable", build_only=True)
        point("staged", directory)
        write_state(PREPARED, f"{tag} {sha}")
    return True


def configured(sha, without_backup=False):
    # Compose interpreta su propio dotenv. Sólo se registran nombres de campos.
    try:
        compose(sha, "config", "--quiet", without_backup=without_backup, capture_output=True)
    except subprocess.CalledProcessError as error:
        if any(f"required variable {field} " in error.stderr for field in ("SITE_HOST", "RESTIC_REPOSITORY")):
            return False
        raise RuntimeError("Configuración de producción inválida; revisar con compose config --quiet") from None
    return True


def services_without_backup(sha):
    # Lo que levantaría `up` con los perfiles de production.env (voz con COMPOSE_PROFILES=voz), salvo backup.
    listed = compose(sha, "config", "--services", without_backup=True, capture_output=True).stdout.split()
    return tuple(sorted(service for service in listed if service != "backup"))


def prepare_data(sha):
    # El primer arranque exige un repositorio ya inicializado. Una base previa,
    # incluso de un despliegue manual, requiere una copia antes de migrar.
    compose(sha, "run", "--rm", "--no-deps", "-T", "backup", "listar")
    volumes = run("docker", "volume", "ls", "-q", "--filter", f"label=com.docker.compose.project={PROJECT}",
                  "--filter", "label=com.docker.compose.volume=postgres", capture_output=True).stdout.strip()
    if not volumes:
        return
    # Incluso "run --no-deps backup iniciar" puede crear el volumen vacío.
    # Una base existente o parcialmente inicializada siempre requiere la copia.
    volume, = volumes.splitlines()
    contents = run("docker", "run", "--rm", "--network", "none", "--mount",
                   f"type=volume,source={volume},target=/datos,readonly,volume-nocopy",
                   "--entrypoint", "find", f"truco-oriental/backup:{sha}",
                   "/datos", "-mindepth", "1", "-maxdepth", "1", "-print", "-quit", capture_output=True)
    if contents.stdout.strip():
        compose(sha, "run", "--rm", "--no-deps", "-T", "backup", "guardar")


def cleanup():
    keep = {(ROOT / name).resolve() for name in ("current", "previous", "staged")}
    for directory in RELEASES.iterdir():
        if directory in keep or not SHA.fullmatch(directory.name):
            continue
        for svc in ("web", "api", "backup"):
            image = f"truco-oriental/{svc}:{directory.name}"
            if subprocess.run(["docker", "image", "inspect", image], stdout=subprocess.DEVNULL,
                              stderr=subprocess.DEVNULL).returncode == 0:
                run("docker", "image", "rm", image)
        shutil.rmtree(directory)


def deploy():
    RELEASES.mkdir(parents=True, exist_ok=True)
    version = published_version()
    if version is None:
        print("main no tiene ninguna versión vX.Y.Z anotada; producción sigue igual", flush=True)
        return
    tag, sha = version
    label = f"{tag} {sha}"
    directory = RELEASES / sha
    current = (ROOT / "current").resolve()
    pending = STATE / "pendiente"
    paused = CONFIG.with_name("copias-pausadas").is_file()
    applied_pause = STATE / "copias-pausadas"
    manual = manual_release(tag)
    if manual and not pending.exists():
        print(f"Publicación manual {manual} activa; se reemplaza con la próxima versión después de {tag}", flush=True)
        return
    if (current == directory and read_state(APPLIED) == label and not pending.exists()
            and paused == applied_pause.exists()):
        return
    if not verified(sha):
        print(f"Esperando verificación de {tag} ({sha}): {LOCAL_CHECK} o check.yml en main", flush=True)
        return
    if not stage(tag, sha):
        return
    if not configured(sha, paused):
        print(f"Preparado {sha}; falta el dominio o el destino de copias.", flush=True)
        if not pending.exists():
            cleanup()
        return
    if published_version() != version:
        return
    target = label + (" sin-copias" if paused else "")
    if not pending.is_file() or pending.read_text().strip() != target:
        if not paused:
            prepare_data(sha)
        if published_version() != version:
            return
        # No sustituir la copia previa si up falla tras aplicar una migración.
        write_state(pending.name, target)
    services = ()
    if paused:
        print("Publicando con copias pausadas por el operador", flush=True)
        compose(sha, "rm", "--stop", "--force", "backup", without_backup=True)
        services = services_without_backup(sha)
    compose(sha, "up", "-d", "--no-build", "--wait", "--wait-timeout", "600", *services, without_backup=paused)
    # Caddy no tiene healthcheck en Compose: verificar el ingreso público con TLS.
    compose(sha, "exec", "-T", "api", "node", "--input-type=module", "-e",
            "for (const path of ['/', '/realms/mesa/.well-known/openid-configuration']) {"
            "const r=await fetch(process.env.WEB_ORIGIN+path,{signal:AbortSignal.timeout(15000)});"
            "if(!r.ok) throw Error(path+' HTTP '+r.status);"
            "if(path!=='/' && (await r.json()).issuer!==process.env.OIDC_ISSUER) throw Error('Emisor');}",
            without_backup=paused)
    if current.is_dir() and current != directory:
        point("previous", current)
    point("current", directory)
    write_state(APPLIED, label)
    if paused:
        applied_pause.touch()
    else:
        applied_pause.unlink(missing_ok=True)
    pending.unlink(missing_ok=True)
    (STATE / MANUAL).unlink(missing_ok=True)
    cleanup()
    print(f"Publicada {tag} ({sha})", flush=True)


def contents(path):
    try:
        return path.read_bytes()
    except FileNotFoundError:
        return None


def outdated_installation():
    """Copias instaladas que difieren de las de la versión publicada en current."""
    release = (ROOT / "current").resolve()
    if not release.is_dir():
        return []
    return [installed for source, installed in INSTALLED.items()
            if contents(installed) != contents(release / source)]


def warn_outdated_installation():
    # No se reemplaza solo: un ejecutor roto ya no podría publicar su corrección. Avisa en cada
    # ejecución hasta que alguien reinstale. "<4>" es la prioridad warning para journald (sd-daemon(3)).
    outdated = outdated_installation()
    if outdated:
        release = (ROOT / "current").resolve().name
        print(f"<4>Aviso: estas copias instaladas no coinciden con la versión publicada {release}: "
              f"{', '.join(map(str, outdated))}. systemd las sigue usando hasta que se reinstalen.", flush=True)
        print(f"<4>Para reinstalar, como administrador: cd {ROOT / 'current'} && {' && '.join(REINSTALL)}",
              flush=True)


def main():
    try:
        deploy()
    finally:
        warn_outdated_installation()


if __name__ == "__main__":
    main()
