"""One bounded local setup or update against the unmodified Flaskr WSGI app."""
import http.client
import json
import secrets
import sys
from pathlib import Path
from threading import Thread
from urllib.parse import urlencode
from wsgiref.simple_server import make_server

tutorial = Path(__file__).resolve().parents[2] / "node_modules/flaskr-upstream/examples/tutorial"
sys.path.insert(0, str(tutorial))
from flask import g, request
from flaskr import create_app
from flaskr.db import get_db, init_db

db_path, command = sys.argv[1:]
args = json.load(sys.stdin)
app = create_app({"DATABASE": db_path, "SECRET_KEY": secrets.token_hex(32)})
ingress = []


def observe_update():
    if request.endpoint != "blog.update":
        return
    ingress.append(g.user["username"])
    db = get_db()
    db.create_function("observed_user", 0, lambda: g.user["username"])
    for stage, timing in [("attempted", "BEFORE"), ("committed", "AFTER")]:
        db.execute(f"""
            CREATE TEMP TRIGGER observe_{stage} {timing} UPDATE ON post BEGIN
              INSERT INTO audit(stage, subject, owner, post_id, body)
              VALUES ('{stage}', observed_user(),
                (SELECT username FROM user WHERE id=NEW.author_id), NEW.id, NEW.body);
            END
        """)


def post(server, path, fields, cookie=""):
    conn = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=3)
    try:
        conn.request("POST", path, urlencode(fields), {
            "Content-Type": "application/x-www-form-urlencoded", "Cookie": cookie})
        response = conn.getresponse()
        response.read()
        assert response.status == 302, (path, response.status)
        return response.getheader("Location"), response.getheader("Set-Cookie", "").split(";")[0]
    finally:
        conn.close()


if args["observe"]:
    app.before_request(observe_update)

if command == "init":
    with app.app_context():
        init_db()
        if args["observe"]:
            get_db().execute("""CREATE TABLE audit(stage, subject, owner, post_id, body)""")

with make_server("127.0.0.1", 0, app) as server:
    thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
    thread.start()
    try:
        for actor, body in args["posts"].items():
            credentials = {"username": actor, "password": "synthetic-" + actor}
            if command == "init":
                assert post(server, "/auth/register", credentials)[0] == "/auth/login"
            location, cookie = post(server, "/auth/login", credentials)
            assert location == "/" and cookie
            path = "/create" if command == "init" else f"/{args['postId']}/update"
            location, _ = post(server, path, {"title": actor, "body": body}, cookie)
            assert location == "/"
    finally:
        server.shutdown()
        thread.join()
print(json.dumps({"location": location, "ingress": ingress}))
