create table chat(
    id text primary key, title text not null, create_time real not null, update_time real not null, list_time real,
    project_id text, archived integer not null, pinned integer not null, index_hash text not null, list_hash text,
    state text not null, body blob, read_at text, temporary integer not null default 0);
create table project(id text primary key, name text not null);
create virtual table chat_text using fts5(id unindexed, title, text);
create table log(seq integer primary key autoincrement, at text not null, kind text not null, chat text, operation text, sync text, facts text not null);
create index log_chat on log(chat, seq);
create index log_sync on log(sync, seq);
create index log_operation on log(operation, seq);
create table meta(key text primary key, value text not null);
create table draft(chat text primary key, text text not null, at text not null);
create table send(operation text primary key, chat text, message text not null, parent text, text text not null, state text not null,
    reason text, at text not null, kind text not null default 'next', temporary text);
create table local_project(id text primary key, name text not null, parent_id text, position integer not null, observed_id text unique);
create index local_project_sibling on local_project(parent_id, position);
create table local_place(chat text primary key, project text not null, position integer not null);
create index local_place_project on local_place(project, position);
pragma user_version = 6;
