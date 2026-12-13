import {Database} from "bun:sqlite";
import {readFileSync} from "node:fs";
import {d1} from "../arcade/profile/test-db";
import {profileRepository} from "../arcade/profile/repository";

export function marketTestDb() {
    const sqlite = new Database(":memory:");
    // D1 always enforces foreign keys, including ON DELETE CASCADE.
    sqlite.exec("PRAGMA foreign_keys = ON");
    for (const file of ["arcade", "market"]) sqlite.exec(readFileSync(new URL(`../../schema/${file}.sql`, import.meta.url), "utf8"));
    const db = d1(sqlite);
    return {
        db,
        sqlite,
        repo: profileRepository(db),
        [Symbol.dispose]() {
            sqlite.close();
        },
    };
}
