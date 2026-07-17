import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client";

type DbEnv = {
	DATABASE_URL?: string;
};

/** Resolve Postgres URL from DATABASE_URL (set in .dev.vars locally, secret in production). */
export function getConnectionString(env: DbEnv): string {
	if (env.DATABASE_URL) return env.DATABASE_URL;
	throw new Error("No database connection configured. Set DATABASE_URL.");
}

/** Create a Prisma client for the given Postgres connection string. */
export function createPrismaClient(connectionString: string): PrismaClient {
	const adapter = new PrismaPg({ connectionString });
	return new PrismaClient({ adapter });
}

export function createPrismaFromEnv(env: DbEnv): PrismaClient {
	return createPrismaClient(getConnectionString(env));
}
