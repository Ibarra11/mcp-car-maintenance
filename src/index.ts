import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpAgent } from "agents/mcp";
import { z } from "zod";
import { createPrismaFromEnv } from "./db";
import type { PrismaClient } from "./generated/prisma/client";

function textResult(data: unknown) {
	return {
		content: [
			{
				type: "text" as const,
				text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
			},
		],
	};
}

function errorResult(message: string) {
	return textResult({ error: message });
}

function parseDate(value: string): Date {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) {
		throw new Error(`Invalid date: ${value}. Use ISO format (YYYY-MM-DD).`);
	}
	return date;
}

async function bumpVehicleMileage(
	prisma: PrismaClient,
	vehicleId: string,
	mileage: number,
) {
	await prisma.vehicle.updateMany({
		where: { id: vehicleId, mileage: { lt: mileage } },
		data: { mileage },
	});
}

export class MyMCP extends McpAgent {
	server = new McpServer({
		name: "Car Maintenance",
		version: "1.0.0",
	});

	private prisma(): PrismaClient {
		return createPrismaFromEnv(this.env);
	}

	async init() {
		this.server.registerTool(
			"addVehicle",
			{
				description: "Add a new vehicle",
				inputSchema: {
					make: z.string(),
					model: z.string(),
					year: z.number().int(),
					mileage: z.number().int().nonnegative(),
				},
			},
			async ({ make, model, year, mileage }) => {
				const vehicle = await this.prisma().vehicle.create({
					data: { make, model, year, mileage },
				});
				return textResult(vehicle);
			},
		);

		this.server.registerTool(
			"updateVehicle",
			{
				description: "Update an existing vehicle",
				inputSchema: {
					id: z.string().uuid(),
					make: z.string().optional(),
					model: z.string().optional(),
					year: z.number().int().optional(),
					mileage: z.number().int().nonnegative().optional(),
				},
			},
			async ({ id, make, model, year, mileage }) => {
				const prisma = this.prisma();
				const existing = await prisma.vehicle.findUnique({ where: { id } });
				if (!existing) return errorResult(`Vehicle not found: ${id}`);

				const vehicle = await prisma.vehicle.update({
					where: { id },
					data: {
						...(make !== undefined ? { make } : {}),
						...(model !== undefined ? { model } : {}),
						...(year !== undefined ? { year } : {}),
						...(mileage !== undefined ? { mileage } : {}),
					},
				});
				return textResult(vehicle);
			},
		);

		this.server.registerTool(
			"deleteVehicle",
			{
				description: "Delete a vehicle and its maintenance/repair history",
				inputSchema: { id: z.string().uuid() },
			},
			async ({ id }) => {
				const prisma = this.prisma();
				const existing = await prisma.vehicle.findUnique({ where: { id } });
				if (!existing) return errorResult(`Vehicle not found: ${id}`);

				await prisma.vehicle.delete({ where: { id } });
				return textResult({ deleted: true, id });
			},
		);

		this.server.registerTool(
			"listVehicles",
			{
				description: "List all vehicles",
				inputSchema: {},
			},
			async () => {
				const vehicles = await this.prisma().vehicle.findMany({
					orderBy: { make: "asc" },
				});
				return textResult(vehicles);
			},
		);

		this.server.registerTool(
			"getVehicle",
			{
				description: "Get a vehicle with maintenance and repair counts",
				inputSchema: { id: z.string().uuid() },
			},
			async ({ id }) => {
				const vehicle = await this.prisma().vehicle.findUnique({
					where: { id },
					include: {
						_count: { select: { maintenances: true, repairs: true } },
					},
				});
				if (!vehicle) return errorResult(`Vehicle not found: ${id}`);
				return textResult(vehicle);
			},
		);

		this.server.registerTool(
			"addMaintenance",
			{
				description: "Add a maintenance record for a vehicle",
				inputSchema: {
					vehicleId: z.string().uuid(),
					description: z.string(),
					date: z.string().describe("ISO date YYYY-MM-DD"),
					mileage: z.number().int().nonnegative(),
					oilChange: z.boolean().optional(),
				},
			},
			async ({ vehicleId, description, date, mileage, oilChange }) => {
				const prisma = this.prisma();
				const vehicle = await prisma.vehicle.findUnique({
					where: { id: vehicleId },
				});
				if (!vehicle) return errorResult(`Vehicle not found: ${vehicleId}`);

				try {
					const record = await prisma.maintenance.create({
						data: {
							vehicleId,
							description,
							date: parseDate(date),
							mileage,
							oilChange: oilChange ?? false,
						},
					});
					await bumpVehicleMileage(prisma, vehicleId, mileage);
					return textResult(record);
				} catch (err) {
					return errorResult(
						err instanceof Error ? err.message : "Failed to add maintenance",
					);
				}
			},
		);

		this.server.registerTool(
			"addOilChange",
			{
				description:
					"Add an oil change (creates a maintenance record with oilChange=true)",
				inputSchema: {
					vehicleId: z.string().uuid(),
					description: z.string().optional(),
					date: z.string().describe("ISO date YYYY-MM-DD"),
					mileage: z.number().int().nonnegative(),
				},
			},
			async ({ vehicleId, description, date, mileage }) => {
				const prisma = this.prisma();
				const vehicle = await prisma.vehicle.findUnique({
					where: { id: vehicleId },
				});
				if (!vehicle) return errorResult(`Vehicle not found: ${vehicleId}`);

				try {
					const record = await prisma.maintenance.create({
						data: {
							vehicleId,
							description: description ?? "Oil change",
							date: parseDate(date),
							mileage,
							oilChange: true,
						},
					});
					await bumpVehicleMileage(prisma, vehicleId, mileage);
					return textResult(record);
				} catch (err) {
					return errorResult(
						err instanceof Error ? err.message : "Failed to add oil change",
					);
				}
			},
		);

		this.server.registerTool(
			"listMaintenance",
			{
				description: "List maintenance records for a vehicle (newest first)",
				inputSchema: { vehicleId: z.string().uuid() },
			},
			async ({ vehicleId }) => {
				const prisma = this.prisma();
				const vehicle = await prisma.vehicle.findUnique({
					where: { id: vehicleId },
				});
				if (!vehicle) return errorResult(`Vehicle not found: ${vehicleId}`);

				const records = await prisma.maintenance.findMany({
					where: { vehicleId },
					orderBy: { date: "desc" },
				});
				return textResult(records);
			},
		);

		this.server.registerTool(
			"addRepair",
			{
				description: "Add a repair record for a vehicle",
				inputSchema: {
					vehicleId: z.string().uuid(),
					description: z.string(),
					date: z.string().describe("ISO date YYYY-MM-DD"),
					mileage: z.number().int().nonnegative(),
				},
			},
			async ({ vehicleId, description, date, mileage }) => {
				const prisma = this.prisma();
				const vehicle = await prisma.vehicle.findUnique({
					where: { id: vehicleId },
				});
				if (!vehicle) return errorResult(`Vehicle not found: ${vehicleId}`);

				try {
					const record = await prisma.repair.create({
						data: {
							vehicleId,
							description,
							date: parseDate(date),
							mileage,
						},
					});
					await bumpVehicleMileage(prisma, vehicleId, mileage);
					return textResult(record);
				} catch (err) {
					return errorResult(
						err instanceof Error ? err.message : "Failed to add repair",
					);
				}
			},
		);

		this.server.registerTool(
			"listRepairs",
			{
				description: "List repair records for a vehicle (newest first)",
				inputSchema: { vehicleId: z.string().uuid() },
			},
			async ({ vehicleId }) => {
				const prisma = this.prisma();
				const vehicle = await prisma.vehicle.findUnique({
					where: { id: vehicleId },
				});
				if (!vehicle) return errorResult(`Vehicle not found: ${vehicleId}`);

				const records = await prisma.repair.findMany({
					where: { vehicleId },
					orderBy: { date: "desc" },
				});
				return textResult(records);
			},
		);
	}
}

export default {
	fetch(request: Request, env: Env, ctx: ExecutionContext) {
		const url = new URL(request.url);

		if (url.pathname === "/mcp") {
			return MyMCP.serve("/mcp").fetch(request, env, ctx);
		}

		return new Response("Not found", { status: 404 });
	},
};
