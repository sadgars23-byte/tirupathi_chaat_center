import { getServerConfig } from "@/lib/env";
import { SqliteRepository } from "@/lib/db/sqlite-repository";
import { SupabaseRepository } from "@/lib/db/supabase-repository";
import type { DbRepository } from "@/lib/db/types";

const globalForDb = globalThis as typeof globalThis & {
  __tccDbRepo?: DbRepository;
};

export function getDbRepository(): DbRepository {
  if (!globalForDb.__tccDbRepo) {
    const config = getServerConfig();
    if (config.databaseMode === "supabase") {
      globalForDb.__tccDbRepo = new SupabaseRepository(config);
    } else {
      globalForDb.__tccDbRepo = new SqliteRepository(config);
    }
  }
  return globalForDb.__tccDbRepo;
}

export function setDbRepositoryForTests(repo: DbRepository | undefined): void {
  globalForDb.__tccDbRepo = repo;
}
