-- RideBox accounts (worker/auth.ts). The first five tables are Better Auth's
-- schema (generated with its migration tool for the email/password, Google,
-- username and database rate-limit setup); keep them in step with the library.

create table "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "image" text, "createdAt" date not null, "updatedAt" date not null, "username" text unique, "displayUsername" text);

create table "session" ("id" text not null primary key, "expiresAt" date not null, "token" text not null unique, "createdAt" date not null, "updatedAt" date not null, "ipAddress" text, "userAgent" text, "userId" text not null references "user" ("id") on delete cascade);

create table "account" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "user" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" date, "refreshTokenExpiresAt" date, "scope" text, "password" text, "createdAt" date not null, "updatedAt" date not null);

create table "verification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" date not null, "createdAt" date not null, "updatedAt" date not null);

create table "rateLimit" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null);

create index "session_userId_idx" on "session" ("userId");
create index "account_userId_idx" on "account" ("userId");
create index "verification_identifier_idx" on "verification" ("identifier");

-- Invite-only sign-up: the owner creates an invite for an email (worker/admin.ts);
-- an account for that email can be created until it expires or is used.
CREATE TABLE invites (
  code       TEXT    PRIMARY KEY,
  email      TEXT    NOT NULL, -- lower-cased
  created_at INTEGER NOT NULL, -- ms since epoch
  expires_at INTEGER NOT NULL, -- ms since epoch
  used_by    TEXT              -- the user id that redeemed it
);
CREATE INDEX invites_email ON invites (email);
