import pytest

from mixer_library.guard import allowed, library_key


def scope(client="127.0.0.1", **headers):
    base = {"host": "127.0.0.1:8830", **{k.replace("_", "-"): v for k, v in headers.items()}}
    return {"type": "http", "client": (client, 5000), "headers": [(k.encode(), v.encode()) for k, v in base.items()]}


def test_no_password_means_this_computer_only():
    assert allowed(scope(), "")
    assert allowed(scope(host="localhost:8830"), "") and allowed(scope(client="::1", host="[::1]:8830"), "")
    assert not allowed(scope(client="192.168.1.20"), "")
    assert not allowed(scope(host="mixer.example.com"), "")   # DNS rebinding, or a tunnel that keeps the name


@pytest.mark.parametrize("header", ["x_forwarded_for", "cf_connecting_ip", "forwarded", "via", "x_real_ip"])
def test_no_password_refuses_proxied_requests(header):
    assert not allowed(scope(**{header: "127.0.0.1"}), "")


def test_with_a_password_only_the_editor_server_gets_in():
    assert not allowed(scope(), "secret")
    assert not allowed(scope(x_mixer_key="secret"), "secret")
    assert not allowed(scope(x_mixer_key=library_key("other")), "secret")
    assert allowed(scope(x_mixer_key=library_key("secret")), "secret")


def test_key_matches_the_editor_server():
    # server/auth.mjs makes the same key; server/auth.test.mjs checks this value too.
    assert library_key("secret").startswith("95e6c67116ea")
