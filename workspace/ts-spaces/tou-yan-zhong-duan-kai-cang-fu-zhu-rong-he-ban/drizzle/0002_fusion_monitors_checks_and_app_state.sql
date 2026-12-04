DROP TABLE `entries`;
--> statement-breakpoint
CREATE TABLE `fusion_monitors` (
	`id` text PRIMARY KEY NOT NULL,
	`symbol` text NOT NULL,
	`mode` text DEFAULT 'window' NOT NULL,
	`manual_until` integer,
	`margin` real NOT NULL,
	`lev` real NOT NULL,
	`max_loss` real NOT NULL,
	`fee_pct` real,
	`hold_c` integer DEFAULT 3 NOT NULL,
	`support` real,
	`resistance` real,
	`atr_abs` real,
	`start_price` real,
	`ended` integer DEFAULT 0 NOT NULL,
	`started_at` integer NOT NULL,
	`ended_at` integer
);
--> statement-breakpoint
CREATE TABLE `fusion_checks` (
	`id` text PRIMARY KEY NOT NULL,
	`monitor_id` text NOT NULL,
	`symbol` text NOT NULL,
	`kind` text NOT NULL,
	`signal_dir` text NOT NULL,
	`price` real NOT NULL,
	`level` real,
	`extreme` real,
	`swing_from` real,
	`move_atr` real,
	`vol_ratio` real,
	`atr_abs` real,
	`level_dist_atr` real,
	`window_label` text DEFAULT '' NOT NULL,
	`outcome` text NOT NULL,
	`signal_factor` real,
	`rec_dir` text,
	`rec_entry` real,
	`rec_stop` real,
	`rec_breakeven` real,
	`rec_p_stop` real,
	`rec_exp_loss` real,
	`base_p_stop` real,
	`base_exp_loss` real,
	`note` text DEFAULT '' NOT NULL,
	`message` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `app_state` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
