import { Entity, EntityHooks, Entities as DatabaseEntities, PlatformaticDatabaseConfig, PlatformaticDatabaseMixin } from '@platformatic/db'
import { PlatformaticApplication, PlatformaticServiceConfig } from '@platformatic/service'
import { type FastifyInstance } from 'fastify'

import { type InvitationDelivery } from './invitationDelivery.ts'
import { type Team } from './team.ts'
import { type TeamApplication } from './teamApplication.ts'
import { type TeamMember } from './teamMember.ts'
import { type User } from './user.ts'
import { type UserIdentity } from './userIdentity.ts'

export { type InvitationDelivery } from './invitationDelivery.ts'
export { type Team } from './team.ts'
export { type TeamApplication } from './teamApplication.ts'
export { type TeamMember } from './teamMember.ts'
export { type User } from './user.ts'
export { type UserIdentity } from './userIdentity.ts'

export interface Entities extends DatabaseEntities {
  invitationDelivery: Entity<InvitationDelivery>
  team: Entity<Team>
  teamApplication: Entity<TeamApplication>
  teamMember: Entity<TeamMember>
  user: Entity<User>
  userIdentity: Entity<UserIdentity>
}

export interface EntityTypes {
  invitationDelivery: InvitationDelivery
  team: Team
  teamApplication: TeamApplication
  teamMember: TeamMember
  user: User
  userIdentity: UserIdentity
}

export interface EntitiesHooks {
  addEntityHooks(entityName: 'invitationDelivery', hooks: EntityHooks<InvitationDelivery>): any
  addEntityHooks(entityName: 'team', hooks: EntityHooks<Team>): any
  addEntityHooks(entityName: 'teamApplication', hooks: EntityHooks<TeamApplication>): any
  addEntityHooks(entityName: 'teamMember', hooks: EntityHooks<TeamMember>): any
  addEntityHooks(entityName: 'user', hooks: EntityHooks<User>): any
  addEntityHooks(entityName: 'userIdentity', hooks: EntityHooks<UserIdentity>): any
}

export interface SchemaGetters {
  getSchema(schemaId: 'invitationDelivery'): {
    '$id': string,
    title: string,
    description: string,
    type: string,
    properties: { [x in keyof InvitationDelivery]: { type: string, nullable?: boolean } },
    required: string[]
  }

getSchema(schemaId: 'team'): {
    '$id': string,
    title: string,
    description: string,
    type: string,
    properties: { [x in keyof Team]: { type: string, nullable?: boolean } },
    required: string[]
  }

getSchema(schemaId: 'teamApplication'): {
    '$id': string,
    title: string,
    description: string,
    type: string,
    properties: { [x in keyof TeamApplication]: { type: string, nullable?: boolean } },
    required: string[]
  }

getSchema(schemaId: 'teamMember'): {
    '$id': string,
    title: string,
    description: string,
    type: string,
    properties: { [x in keyof TeamMember]: { type: string, nullable?: boolean } },
    required: string[]
  }

getSchema(schemaId: 'user'): {
    '$id': string,
    title: string,
    description: string,
    type: string,
    properties: { [x in keyof User]: { type: string, nullable?: boolean } },
    required: string[]
  }

getSchema(schemaId: 'userIdentity'): {
    '$id': string,
    title: string,
    description: string,
    type: string,
    properties: { [x in keyof UserIdentity]: { type: string, nullable?: boolean } },
    required: string[]
  }
}

export type ServerInstance<Configuration = PlatformaticDatabaseConfig> = FastifyInstance & {
  platformatic: PlatformaticApplication<Configuration> & PlatformaticDatabaseMixin<Entities> & EntitiesHooks & SchemaGetters
}
