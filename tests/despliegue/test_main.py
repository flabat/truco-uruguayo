import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

REPO = Path(__file__).resolve().parents[2]
FILE = REPO / "infra/despliegue/desplegar.py"
spec = importlib.util.spec_from_file_location("desplegar", FILE)
d = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d)


class DeployTest(unittest.TestCase):
    sha = "a" * 40
    old = "b" * 40

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        for name, path in {"ROOT": root, "STATE": root / "state", "RELEASES": root / "automaticas"}.items():
            self.mock(d, name, new=path)
            path.mkdir(exist_ok=True)
        self.mock(d, "CONFIG", new=root / "production.env")
        (d.RELEASES / self.old).mkdir()
        (d.RELEASES / self.sha).mkdir()
        self.head = self.mock(d, "published_version", return_value=("v1.1.0", self.sha))
        self.ci = self.mock(d, "verified", return_value=True)
        self.stage = self.mock(d, "stage", return_value=True)
        self.config = self.mock(d, "configured", return_value=True)
        self.backup = self.mock(d, "prepare_data")
        self.compose = self.mock(d, "compose")
        self.services = self.mock(d, "services_without_backup", return_value=("api", "db", "identidad", "web"))
        self.mock(d, "cleanup")

    def mock(self, target, name, **kwargs):
        patcher = patch.object(target, name, **kwargs)
        self.addCleanup(patcher.stop)
        return patcher.start()

    def test_no_version_keeps_production(self):
        d.point("current", d.RELEASES / self.old)
        self.head.return_value = None
        with patch("builtins.print"):
            d.deploy()
        self.ci.assert_not_called()
        self.stage.assert_not_called()
        self.compose.assert_not_called()
        self.assertEqual((d.ROOT / "current").resolve(), d.RELEASES / self.old)

    def test_untagged_merge_keeps_published_version(self):
        d.deploy()
        self.assertEqual(d.read_state(d.APPLIED), f"v1.1.0 {self.sha}")
        self.stage.reset_mock()
        self.compose.reset_mock()
        # main avanzó sin etiqueta: la versión más alta sigue siendo la misma.
        d.deploy()
        self.stage.assert_not_called()
        self.compose.assert_not_called()

    def test_rollback_tags_an_earlier_commit_with_a_higher_version(self):
        d.deploy()
        self.head.return_value = ("v1.1.1", self.old)
        d.deploy()
        self.stage.assert_called_with("v1.1.1", self.old)
        self.assertEqual((d.ROOT / "current").resolve(), d.RELEASES / self.old)
        self.assertEqual((d.ROOT / "previous").resolve(), d.RELEASES / self.sha)
        self.assertEqual(d.read_state(d.APPLIED), f"v1.1.1 {self.old}")

    def test_new_tag_on_running_commit_republishes(self):
        d.deploy()
        self.compose.reset_mock()
        self.head.return_value = ("v1.2.0", self.sha)
        d.deploy()
        self.stage.assert_called_with("v1.2.0", self.sha)
        self.compose.assert_any_call(self.sha, "up", "-d", "--no-build", "--wait", "--wait-timeout",
                                     "600", without_backup=False)
        self.assertEqual(d.read_state(d.APPLIED), f"v1.2.0 {self.sha}")

    def test_failed_checks_never_stage(self):
        self.ci.return_value = False
        d.deploy()
        self.stage.assert_not_called()
        self.compose.assert_not_called()

    def test_missing_launch_configuration_stages_only(self):
        self.config.return_value = False
        d.deploy()
        self.stage.assert_called_once_with("v1.1.0", self.sha)
        self.backup.assert_not_called()
        self.compose.assert_not_called()
        self.assertFalse((d.ROOT / "current").exists())

    def test_superseded_build_never_switches(self):
        self.head.side_effect = [("v1.1.0", self.sha), ("v1.2.0", "c" * 40)]
        d.deploy()
        self.backup.assert_not_called()
        self.compose.assert_not_called()

    def test_failed_backup_never_changes_running_release(self):
        d.point("current", d.RELEASES / self.old)
        self.backup.side_effect = RuntimeError("copia")
        with self.assertRaises(RuntimeError):
            d.deploy()
        self.compose.assert_not_called()
        self.assertEqual((d.ROOT / "current").resolve(), d.RELEASES / self.old)

    def test_pause_and_resume_on_same_commit(self):
        pause = d.CONFIG.with_name("copias-pausadas")
        pause.touch()
        for tag, sha in (("v1.0.0", self.old), ("v1.1.0", self.sha)):
            self.head.return_value = (tag, sha)
            d.deploy()
            self.backup.assert_not_called()
            self.compose.assert_any_call(sha, "rm", "--stop", "--force", "backup", without_backup=True)
            self.compose.assert_any_call(sha, "up", "-d", "--no-build", "--wait", "--wait-timeout",
                                         "600", "api", "db", "identidad", "web", without_backup=True)
            self.assertEqual((d.ROOT / "current").resolve(), d.RELEASES / sha)
        self.compose.reset_mock()
        d.deploy()
        self.compose.assert_not_called()
        pause.unlink()
        self.config.return_value = False
        d.deploy()
        self.compose.assert_not_called()
        self.config.return_value = True
        d.deploy()
        self.backup.assert_called_once_with(self.sha)
        self.compose.assert_any_call(self.sha, "up", "-d", "--no-build", "--wait", "--wait-timeout",
                                     "600", without_backup=False)
        self.assertFalse((d.STATE / "copias-pausadas").exists())

    def test_paused_backups_still_start_voice_profile(self):
        d.CONFIG.with_name("copias-pausadas").touch()
        self.services.return_value = ("api", "db", "identidad", "voz", "web")
        d.deploy()
        self.services.assert_called_once_with(self.sha)
        self.compose.assert_any_call(self.sha, "up", "-d", "--no-build", "--wait", "--wait-timeout",
                                     "600", "api", "db", "identidad", "voz", "web", without_backup=True)
        self.assertEqual((d.ROOT / "current").resolve(), d.RELEASES / self.sha)

    def test_manual_release_holds_until_a_new_version(self):
        d.point("current", d.RELEASES / self.old)
        (d.STATE / "manual").write_text(f"v1.1.0 {'c' * 40}-sucio\n")
        with patch("builtins.print"):
            d.deploy()
        self.ci.assert_not_called()
        self.compose.assert_not_called()
        self.assertEqual(d.manual_release("v1.1.0"), "c" * 40 + "-sucio")
        # La siguiente versión reemplaza la publicación manual y retira la marca.
        (d.STATE / "manual").write_text(f"v1.0.0 {'c' * 40}\n")
        d.deploy()
        self.assertEqual((d.ROOT / "current").resolve(), d.RELEASES / self.sha)
        self.assertFalse((d.STATE / "manual").exists())

    def test_removing_the_manual_mark_restores_the_running_commit(self):
        d.deploy()
        # `npm run vps` reemplazó los contenedores, marcó la versión y borró STATE/version.
        (d.STATE / "manual").write_text(f"v1.1.0 {'c' * 40}\n")
        (d.STATE / d.APPLIED).unlink()
        (d.STATE / "manual").unlink()
        self.compose.reset_mock()
        d.deploy()
        self.compose.assert_any_call(self.sha, "up", "-d", "--no-build", "--wait", "--wait-timeout",
                                     "600", without_backup=False)
        self.assertEqual(d.read_state(d.APPLIED), f"v1.1.0 {self.sha}")

    def test_retry_after_health_failure_preserves_pre_migration_backup(self):
        d.point("current", d.RELEASES / self.old)
        self.compose.side_effect = [None, RuntimeError("TLS")]
        with self.assertRaises(RuntimeError):
            d.deploy()
        self.assertEqual((d.STATE / "pendiente").read_text().strip(), f"v1.1.0 {self.sha}")
        self.assertEqual((d.ROOT / "current").resolve(), d.RELEASES / self.old)
        self.compose.side_effect = None
        d.deploy()
        self.backup.assert_called_once_with(self.sha)
        self.assertEqual((d.ROOT / "current").resolve(), d.RELEASES / self.sha)
        self.assertEqual((d.ROOT / "previous").resolve(), d.RELEASES / self.old)
        self.compose.reset_mock()
        d.deploy()
        self.compose.assert_not_called()


class ChecksTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.credential = Path(directory.name) / "github-read-token"
        self.credential.write_text("solo-lectura\n")
        env = patch.dict(os.environ, CREDENTIALS_DIRECTORY=directory.name)
        env.start()
        self.addCleanup(env.stop)

    def test_git_auth_for_private_reads(self):
        with patch.object(d, "run") as run:
            d.github_git("ls-remote", d.REMOTE)
        args = run.call_args.args
        env = run.call_args.kwargs["env"]
        self.assertIn(f"--config-env=http.{d.REMOTE}.extraHeader=TRUCO_GIT_AUTH", args)
        self.assertIn("http.followRedirects=false", args)
        self.assertEqual(env["GIT_TERMINAL_PROMPT"], "0")
        basic = env["TRUCO_GIT_AUTH"].removeprefix("Authorization: Basic ")
        self.assertEqual(d.base64.b64decode(basic), b"x-access-token:solo-lectura")
        self.assertFalse(any(basic in arg or "solo-lectura" in arg for arg in args))
        self.assertNotIn("TRUCO_GIT_AUTH", os.environ)

    def test_missing_or_empty_credential_stops_before_git(self):
        self.credential.unlink()
        with patch.object(d, "run") as run:
            with self.assertRaises(FileNotFoundError):
                d.published_version()
            self.credential.write_text("\n")
            with self.assertRaises(ValueError):
                d.published_version()
            run.assert_not_called()

    def test_latest_annotated_semantic_version(self):
        a, b, c, e = ("a" * 40, "b" * 40, "c" * 40, "e" * 40)
        listing = "\n".join([
            f"{a}\trefs/heads/main",
            f"{e}\trefs/tags/v1.9.0", f"{b}\trefs/tags/v1.9.0^{{}}",
            f"{e}\trefs/tags/v1.10.0", f"{c}\trefs/tags/v1.10.0^{{}}",
            f"{a}\trefs/tags/v2.0.0",  # Liviana: sin línea de cambios.
            f"{e}\trefs/tags/v3.0", f"{a}\trefs/tags/v3.0^{{}}",
            f"{e}\trefs/tags/v03.0.0", f"{a}\trefs/tags/v03.0.0^{{}}",
            f"{e}\trefs/tags/v4.0.0-rc1", f"{a}\trefs/tags/v4.0.0-rc1^{{}}",
            f"{e}\trefs/tags/baraja-tatu-v1", f"{a}\trefs/tags/baraja-tatu-v1^{{}}",
        ])
        self.assertEqual(d.latest_version(listing), ("v1.10.0", c))
        self.assertIsNone(d.latest_version(f"{a}\trefs/heads/main\n{a}\trefs/tags/v1.0.0"))

    def test_published_version_requires_the_tag_on_main(self):
        main, tagged = "a" * 40, "b" * 40
        listing = f"{main}\trefs/heads/main\n{'e' * 40}\trefs/tags/v1.0.0\n{tagged}\trefs/tags/v1.0.0^{{}}\n"
        output = subprocess.CompletedProcess([], 0, listing)
        for status, ok in [("ahead", True), ("identical", True), ("behind", False), ("diverged", False)]:
            with self.subTest(status=status), patch.object(d, "run", return_value=output), \
                    patch.object(d, "github_api", return_value={"status": status}) as api:
                if ok:
                    self.assertEqual(d.published_version(), ("v1.0.0", tagged))
                else:
                    with self.assertRaises(ValueError):
                        d.published_version()
                api.assert_called_once_with(f"compare/{tagged}...{main}?per_page=1")
        with patch.object(d, "run", return_value=subprocess.CompletedProcess([], 0, f"{main}\trefs/heads/main\n")), \
                patch.object(d, "github_api") as api:
            self.assertIsNone(d.published_version())
            api.assert_not_called()
        with patch.object(d, "run", return_value=subprocess.CompletedProcess([], 0, "")), self.assertRaises(ValueError):
            d.published_version()

    def test_exact_successful_push_only(self):
        sha = "a" * 40
        run = dict(head_sha=sha, event="push", head_branch="main", status="completed", conclusion="success")
        for change, expected in [({}, True), ({"head_sha": "b"*40}, False), ({"event":"pull_request"}, False),
                                 ({"head_branch":"test"}, False), ({"status":"in_progress"}, False),
                                 ({"conclusion":"failure"}, False)]:
            data = json.dumps({"workflow_runs":[dict(run, **change)]}).encode()
            with self.subTest(change=change), patch.object(d.urllib.request, "urlopen", return_value=io.BytesIO(data)) as get:
                self.assertEqual(d.workflow_verified(sha), expected)
                request = get.call_args.args[0]
                self.assertEqual(request.get_header("Authorization"), "Bearer solo-lectura")
                self.assertNotIn("Authorization", request.headers)  # No reenviar en redirecciones.

    def statuses(self, statuses):
        return patch.object(d.urllib.request, "urlopen", return_value=io.BytesIO(json.dumps(statuses).encode()))

    def test_latest_local_status_verifies(self):
        sha = "a" * 40
        local = lambda state: {"context": d.LOCAL_CHECK, "state": state}
        for statuses, expected in [([local("success")], True), ([local("failure"), local("success")], False),
                                   ([{"context": "otro", "state": "success"}, local("success")], True),
                                   ([{"context": "otro", "state": "success"}], False), ([], False)]:
            with self.subTest(statuses=statuses), self.statuses(statuses) as get:
                self.assertEqual(d.locally_verified(sha), expected)
                self.assertIn(f"/commits/{sha}/statuses", get.call_args.args[0].full_url)

    def test_respaldo_del_mantenedor_durante_caida_solo_acredita_el_squash_verificado(self):
        squash, siguiente = "c" * 40, "d" * 40
        publicados = {squash: [{"context": d.LOCAL_CHECK, "state": "success"}]}

        def proveedor(ruta):
            for sha in (squash, siguiente):
                if ruta == f"commits/{sha}/statuses?per_page=100":
                    return publicados.get(sha, [])
            raise d.urllib.error.URLError("Actions no disponible")

        with patch.object(d, "CONFIG", self.credential.with_name("sin-bypass")), \
                patch.object(d, "github_api", side_effect=proveedor):
            self.assertTrue(d.verified(squash))
            with self.assertRaises(d.urllib.error.URLError):
                d.verified(siguiente)

    def test_status_permission_error_falls_back_to_workflow(self):
        error = d.urllib.error.HTTPError("https://api.github.com", 403, "Forbidden", {}, io.BytesIO())
        with patch.object(d.urllib.request, "urlopen", side_effect=error), patch("builtins.print"):
            self.assertFalse(d.locally_verified("a" * 40))
        with tempfile.TemporaryDirectory() as tmp, patch.object(d, "CONFIG", Path(tmp) / "production.env"), \
                patch.object(d, "locally_verified", return_value=False), \
                patch.object(d, "workflow_verified", return_value=True) as workflow:
            self.assertTrue(d.verified("a" * 40))
            workflow.assert_called_once_with("a" * 40)

    def test_config_variable_skips_gate(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = Path(tmp) / "production.env"
            with patch.object(d, "CONFIG", config), patch.object(d, "github_api") as api, patch("builtins.print"):
                for text, skipped in [("", False), ("DESPLIEGUE_SIN_VERIFICAR=0\n", False),
                                      ("DESPLIEGUE_SIN_VERIFICAR=1\n", True), ('export DESPLIEGUE_SIN_VERIFICAR="1"\n', True),
                                      ("# DESPLIEGUE_SIN_VERIFICAR=1\n", False), ("OTRO_DESPLIEGUE_SIN_VERIFICAR=1\n", False),
                                      ("DESPLIEGUE_SIN_VERIFICAR=1\nDESPLIEGUE_SIN_VERIFICAR=0\n", False)]:
                    with self.subTest(text=text):
                        config.write_text(text)
                        api.reset_mock()
                        # Sin la variable se consultan el estado local y luego el workflow.
                        api.side_effect = [[], {"workflow_runs": []}]
                        self.assertEqual(d.verified("a" * 40), skipped)
                        self.assertEqual(api.called, not skipped)

    def test_services_without_backup_follow_compose_profiles(self):
        # Compose lista los servicios en cualquier orden y sólo incluye voz con su perfil activo.
        for listed, expected in [("db api identidad backup web\n", ("api", "db", "identidad", "web")),
                                 ("db identidad voz web api backup\n", ("api", "db", "identidad", "voz", "web"))]:
            with self.subTest(listed=listed), patch.object(d, "compose") as compose:
                compose.return_value = subprocess.CompletedProcess([], 0, listed)
                self.assertEqual(d.services_without_backup("a" * 40), expected)
                compose.assert_called_once_with("a" * 40, "config", "--services", without_backup=True,
                                                capture_output=True)

    def test_data_checks_for_new_and_existing_volumes(self):
        for volume, contents in [("", ""), ("truco-produccion_postgres", ""), ("truco-produccion_postgres", "/datos/PG_VERSION")]:
            with self.subTest(volume=volume, contents=contents), patch.object(d, "compose") as compose, patch.object(d, "run") as run:
                run.side_effect = [subprocess.CompletedProcess([], 0, value) for value in (volume, contents)]
                d.prepare_data("a" * 40)
                self.assertEqual([call.args[-1] for call in compose.call_args_list],
                                 ["listar", "guardar"] if contents else ["listar"])

    def test_build_exports_exact_commit_and_uses_separate_image_tags(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            remote = root / "remote"
            subprocess.run(["git","init","-q","-b","main",remote], check=True)
            (remote/"version").write_text("prueba")
            subprocess.run(["git","-C",remote,"add","version"],check=True)
            subprocess.run(["git","-C",remote,"-c","user.name=CI","-c","user.email=ci@example.test",
                            "commit","-qm","prueba"],check=True)
            state = root / "state"
            releases = root / "releases"
            state.mkdir()
            releases.mkdir()
            git = ["git", "-C", remote, "-c", "user.name=CI", "-c", "user.email=ci@example.test"]
            subprocess.run([*git, "tag", "-a", "v1.0.0", "-m", "v1.0.0: prueba"], check=True)
            # Un merge posterior sin etiqueta no cambia la versión.
            subprocess.run([*git, "commit", "-q", "--allow-empty", "-m", "sin etiqueta"], check=True)
            with patch.multiple(d, ROOT=root, STATE=state, RELEASES=releases, REMOTE=remote.as_uri()), \
                    patch.object(d, "github_api", return_value={"status": "ahead"}), patch.object(d,"compose") as compose:
                tag, sha = d.published_version()
                self.assertEqual(tag, "v1.0.0")
                self.assertNotEqual(sha, subprocess.run(["git", "-C", remote, "rev-parse", "main"], check=True,
                                                        capture_output=True, text=True).stdout.strip())
                self.assertTrue(d.stage(tag, sha))
                self.assertEqual((root/"staged"/"version").read_text(), "prueba")
                self.assertEqual((root/"staged").resolve(), releases/sha)
                self.assertEqual([call.args for call in compose.call_args_list],
                                 [(sha, "build"), (sha, "pull", "--ignore-buildable")])
                self.assertEqual(compose.call_args_list[0].kwargs, {"build_only": True, "tag": "v1.0.0"})
                compose.reset_mock()
                self.assertTrue(d.stage(tag, sha))
                compose.assert_not_called()
                # Otra etiqueta en el mismo commit reconstruye para grabarla en la API.
                self.assertTrue(d.stage("v1.0.1", sha))
                self.assertEqual(compose.call_args_list[0].kwargs, {"build_only": True, "tag": "v1.0.1"})

    def test_build_records_the_tag_for_the_api(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(d, "RELEASES", Path(tmp)), \
                patch.object(d, "run") as run:
            d.compose("a" * 40, "build", build_only=True, tag="v1.2.3")
            env = run.call_args.kwargs["env"]
            self.assertEqual((env["TRUCO_RELEASE"], env["TRUCO_ETIQUETA"], env["TRUCO_RAMA"], env["TRUCO_SUCIO"]),
                             ("a" * 40, "v1.2.3", "main", "0"))
            self.assertRegex(env["TRUCO_FECHA"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
            d.compose("a" * 40, "up")
            self.assertNotIn("TRUCO_ETIQUETA", run.call_args.kwargs["env"])


class InstallationTest(unittest.TestCase):
    """systemd usa copias instaladas a mano; si difieren de la versión publicada, el registro avisa."""
    sha = "a" * 40
    new = "c" * 40

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.installed = {}
        for source in d.INSTALLED:
            installed = self.root / "instalado" / Path(source).name
            installed.parent.mkdir(exist_ok=True)
            installed.write_text(f"{source} de {self.sha}\n")
            self.installed[source] = installed
        patcher = patch.multiple(d, ROOT=self.root, INSTALLED=self.installed)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.release = self.publish(self.sha)

    def publish(self, sha, changed=()):
        release = self.root / "automaticas" / sha
        for source in d.INSTALLED:
            published = release / source
            published.parent.mkdir(parents=True, exist_ok=True)
            published.write_text(f"{source} de {self.new if source in changed else self.sha}\n")
        d.point("current", release)
        return release

    def warnings(self, action=None):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            (action or d.warn_outdated_installation)()
        return output.getvalue().splitlines()

    def test_matching_installation_is_silent(self):
        self.assertEqual(self.warnings(), [])

    def test_changed_runner_warns_with_reinstall_command(self):
        runner = "infra/despliegue/desplegar.py"
        (self.release / runner).write_text("ejecutor nuevo\n")
        lines = self.warnings()
        self.assertEqual(len(lines), 2)
        # "<4>" es la prioridad warning de sd-daemon(3): journald la aplica y la quita del texto.
        self.assertTrue(all(line.startswith("<4>") for line in lines))
        self.assertIn(str(self.installed[runner]), lines[0])
        self.assertIn(self.sha, lines[0])
        self.assertNotIn("truco-deploy.timer", lines[0])
        self.assertIn(f"cd {self.root / 'current'} && " + " && ".join(d.REINSTALL), lines[1])

    def test_changed_or_missing_unit_warns(self):
        timer = "infra/despliegue/truco-deploy.timer"
        service = "infra/despliegue/truco-deploy.service"
        for change in (lambda: self.installed[timer].write_text("[Timer]\nOnUnitInactiveSec=1min\n"),
                       lambda: self.installed[timer].unlink(),
                       lambda: (self.release / timer).unlink()):
            with self.subTest(change=change):
                self.release = self.publish(self.sha)
                for source, installed in self.installed.items():
                    installed.write_text(f"{source} de {self.sha}\n")
                change()
                lines = self.warnings()
                self.assertEqual(len(lines), 2)
                self.assertIn(str(self.installed[timer]), lines[0])
                self.assertNotIn(str(self.installed[service]), lines[0])

    def test_without_published_release_is_silent(self):
        (self.root / "current").unlink()
        self.assertEqual(self.warnings(), [])
        # Un enlace roto tampoco tiene con qué comparar.
        (self.root / "current").symlink_to(self.root / "automaticas" / ("d" * 40))
        self.assertEqual(self.warnings(), [])

    def test_runs_after_each_deploy_against_the_new_release(self):
        # El aviso compara con la versión que la misma ejecución acaba de publicar.
        runner = "infra/despliegue/desplegar.py"
        with patch.object(d, "deploy", side_effect=lambda: self.publish(self.new, changed={runner})) as deploy:
            lines = self.warnings(d.main)
        deploy.assert_called_once_with()
        self.assertEqual(len(lines), 2)
        self.assertIn(self.new, lines[0])
        # Sin publicaciones nuevas, el aviso se repite en cada ejecución hasta que se reinstala.
        with patch.object(d, "deploy"):
            self.assertEqual(len(self.warnings(d.main)), 2)
            shutil.copy(self.root / "current" / runner, self.installed[runner])
            self.assertEqual(self.warnings(d.main), [])

    def test_failed_deploy_still_warns(self):
        (self.release / "infra/despliegue/desplegar.py").write_text("ejecutor nuevo\n")
        output = io.StringIO()
        with patch.object(d, "deploy", side_effect=RuntimeError("TLS")), contextlib.redirect_stdout(output):
            with self.assertRaises(RuntimeError):
                d.main()
        self.assertEqual(len(output.getvalue().splitlines()), 2)


class InstalledPathsTest(unittest.TestCase):
    def test_paths_match_units_and_guide(self):
        unit = (REPO / "infra/despliegue/truco-deploy.service").read_text()
        execstart = next(line for line in unit.splitlines() if line.startswith("ExecStart="))
        self.assertTrue(execstart.endswith(f" {d.INSTALLED['infra/despliegue/desplegar.py']}"))
        for source, installed in d.INSTALLED.items():
            self.assertTrue((REPO / source).is_file(), source)
            if source.endswith((".service", ".timer")):
                self.assertEqual(installed, Path("/etc/systemd/system") / Path(source).name)
        guide = (REPO / "docs/produccion.md").read_text()
        for command in d.REINSTALL:
            self.assertIn(f"\n{command}\n", guide)
