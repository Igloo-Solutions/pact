-- content_hash is the SHA-256 of the source body as UTF-8 text, so anyone can check it against the
-- body they read. Sources captured through PACT stored a hash of the JSON-quoted body instead.
-- Imported legacy sources already carry the plain hash and are left alone.
UPDATE pact.sources SET content_hash=encode(sha256(convert_to(body,'UTF8')),'hex') WHERE actor<>'migration:legacy-wiki';
