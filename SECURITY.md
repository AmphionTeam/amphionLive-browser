# Security

[中文](SECURITY.zh-CN.md)

If you find a problem that could be exploited (for example, text on a web page that makes the assistant do something the user did not ask for, bypasses a confirmation or reads a password, or another program that can pose as the extension and connect to DSH), please do not open a public issue. Contact the maintainers privately first (through the security contact on the repository page) with the steps to reproduce it and its impact. Once confirmed, we fix it and, if you wish, credit you in the release notes.

Protections by design, for reference:

- Page content is handed to the model only as data; submitting, paying, deleting and sending need the user's confirmation; password and card number fields are never filled in.
- The DSH plugin listens on 127.0.0.1 only; the extension has to pair with it, or its id is trusted in advance by the install script.
- The server's access code travels only in the Authorization header; DSH's WebSocket uses a one-time ticket valid for 60 seconds; the server's DSH has only the page tools.
