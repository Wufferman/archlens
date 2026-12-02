import { repositoryContract } from './contract';
import { contractTargets } from './targets';

for (const target of contractTargets()) repositoryContract(target);
