-- The social space: posts on a group's board, their comments, and poll votes.
-- The rules every social migration follows are at the top of 0100_social_groups.sql.

-- A post always has its group: the index refuses one for a group it does not hold, because the
-- group's row is where the post's `seq` comes from. So removing a group removes its posts.
CREATE TABLE social_posts (
  uri            text PRIMARY KEY,
  group_did      text NOT NULL REFERENCES social_groups (did) ON DELETE CASCADE,
  -- Per-group, from `social_groups.post_seq` (`nextPostSeq`). Kept on update.
  seq            integer NOT NULL,
  author_did     text NOT NULL DEFAULT '',
  text           text NOT NULL DEFAULT '',
  facets         text NOT NULL DEFAULT '',
  media          text NOT NULL DEFAULT '',
  embed          text NOT NULL DEFAULT '',
  created_at     double precision NOT NULL DEFAULT 0,
  edited_at      double precision NOT NULL DEFAULT 0,
  -- Maintained by the index (`recountComments`).
  comment_count  integer NOT NULL DEFAULT 0,
  hidden         boolean NOT NULL DEFAULT false,
  poll           text NOT NULL DEFAULT '',
  -- Maintained by the index from `social_poll_votes` (`recountPollTally`).
  poll_tally     text NOT NULL DEFAULT '',
  -- The paging walk: a group's newest posts by `seq`. Also says a group never has two posts at one seq.
  UNIQUE (group_did, seq)
);
-- A person's profile lists their posts across groups (`listPostsBy`).
CREATE INDEX social_posts_author_idx ON social_posts (author_did);

-- No foreign key to the post or the group: the reconciler may index a comment before its post.
-- Removing a post or a group deletes its comments by hand (cascade.ts).
CREATE TABLE social_comments (
  uri         text PRIMARY KEY,
  post_uri    text NOT NULL,
  parent_uri  text NOT NULL DEFAULT '',
  group_did   text NOT NULL,
  author_did  text NOT NULL DEFAULT '',
  text        text NOT NULL DEFAULT '',
  facets      text NOT NULL DEFAULT '',
  media       text NOT NULL DEFAULT '',
  embed       text NOT NULL DEFAULT '',
  depth       integer NOT NULL DEFAULT 0,
  created_at  double precision NOT NULL DEFAULT 0,
  edited_at   double precision NOT NULL DEFAULT 0,
  hidden      boolean NOT NULL DEFAULT false
);
CREATE INDEX social_comments_post_idx ON social_comments (post_uri);
CREATE INDEX social_comments_parent_idx ON social_comments (parent_uri);
CREATE INDEX social_comments_group_idx ON social_comments (group_did);

-- App-private, one per person per poll. A vote is only ever set on a post the index holds, and
-- goes with it. Who voted for what reaches nobody but the voter.
CREATE TABLE social_poll_votes (
  post_uri   text NOT NULL REFERENCES social_posts (uri) ON DELETE CASCADE,
  voter_did  text NOT NULL,
  group_did  text NOT NULL,
  option     integer NOT NULL,
  voted_at   double precision NOT NULL DEFAULT 0,
  PRIMARY KEY (post_uri, voter_did)
);
CREATE INDEX social_poll_votes_group_idx ON social_poll_votes (group_did);
-- `my_poll_votes`: a person's votes, newest first.
CREATE INDEX social_poll_votes_voter_idx ON social_poll_votes (voter_did, voted_at DESC);
