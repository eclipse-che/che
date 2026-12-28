/** *******************************************************************
 * copyright (c) 2026 Red Hat, Inc.
 *
 * This program and the accompanying materials are made
 * available under the terms of the Eclipse Public License 2.0
 * which is available at https://www.eclipse.org/legal/epl-2.0/
 *
 * SPDX-License-Identifier: EPL-2.0
 **********************************************************************/
import { expect } from 'chai';
import { ShellString } from 'shelljs';
import { isDeepStrictEqual } from 'util';
import { DriverHelper } from './DriverHelper';
import { ShellExecutor } from './ShellExecutor';
import { Logger } from './Logger';

interface RegistryResource {
	apiVersion: string;
	kind: string;
	metadata: {
		name: string;
		namespace: string;
		uid: string;
		deletionTimestamp?: string;
		labels?: Record<string, string>;
		annotations?: Record<string, string>;
		ownerReferences?: object[];
	};
}

interface RegistryConfigMap extends RegistryResource {
	data?: Record<string, string>;
	binaryData?: Record<string, string>;
}

interface RegistryCheCluster extends RegistryResource {
	status?: { openVSXURL?: string };
	spec: {
		components: {
			openVSXRegistry?: { enable?: boolean; [key: string]: unknown };
			pluginRegistry?: { openVSXURL?: string; [key: string]: unknown };
		};
	};
}

export interface RegistryPod extends RegistryResource {
	status?: { phase?: string; conditions?: { type: string; status: string }[] };
}

export class RegistryTestUtil {
	private originalCluster?: RegistryCheCluster;
	private originalConfigMap?: RegistryConfigMap;
	private publishingConfigMap?: RegistryConfigMap;
	private originalResources: string[] = [];
	private originallyEnabled: boolean = false;
	private originalPluginRegistryPresent: boolean = false;
	private originalPublisherJobUids: string[] = [];
	private originalPublisherPodUids: string[] = [];
	private testExtensionIds: string[] = [];
	private configurationAttempted: boolean = false;
	private publicationAttempted: boolean = false;
	private emptyRegistryVerified: boolean = false;

	constructor(
		private readonly shellExecutor: ShellExecutor,
		private readonly driverHelper: DriverHelper
	) {}

	get namespace(): string {
		if (!this.originalCluster) {
			throw new Error('The original CheCluster has not been captured');
		}
		return this.originalCluster.metadata.namespace;
	}

	async enable(): Promise<void> {
		const clusters: { items: RegistryCheCluster[] } = JSON.parse(this.execute('get checluster --all-namespaces -o json').stdout);
		expect(clusters.items, 'Expected one CheCluster').to.have.lengthOf(1);
		// capture state before enabling the operand; a disabled registry may have no ConfigMap or pods.
		this.originalCluster = clusters.items[0];
		this.originalConfigMap = this.getConfigMap();
		this.originalResources = this.getResourceNames();
		// when enable is omitted, the existing deployment identifies the effective starting mode.
		this.originallyEnabled =
			this.originalCluster.spec.components.openVSXRegistry?.enable ??
			this.originalResources.some((name: string): boolean => /^deployment(?:\.apps)?\/openvsx-server$/.test(name));
		this.originalPluginRegistryPresent = this.getPods('plugin-registry').length > 0;
		this.originalPublisherJobUids = this.getPublisherJobs().map((job: RegistryResource): string => job.metadata.uid);
		Logger.info(`Prepare OpenVSX in ${this.namespace}; original state: ${this.originallyEnabled ? 'enabled' : 'disabled'}`);

		// mark before sending the patch: an API timeout does not mean that the server rejected it.
		this.configurationAttempted = true;
		// pause auto-updates and clear any URL override so this test uses only the managed registry.
		this.patch('checluster', this.originalCluster.metadata.name, 'merge', {
			spec: {
				components: {
					openVSXRegistry: { enable: true, extensionAutoUpdate: { enable: false } },
					pluginRegistry: { openVSXURL: null }
				}
			}
		});
		const configured: RegistryCheCluster = this.getCluster();
		expect(configured.spec.components.openVSXRegistry?.enable, 'The operator must accept the OpenVSX enable setting').to.equal(true);
		expect(configured.spec.components.pluginRegistry?.openVSXURL, 'A custom registry URL must not override the managed registry')
			.undefined;
		await this.waitForReadyPods('openvsx-server');
		await this.waitForReadyPods('openvsx-database');
		await this.waitFor(
			(): boolean => !!this.getCluster().status?.openVSXURL?.endsWith('/openvsx'),
			'Waiting for the managed registry URL'
		);
	}

	verifyEmptyRegistry(): void {
		// keep the operator-created empty ConfigMap for cleanup, even if it did not exist before setup.
		this.publishingConfigMap = this.getConfigMap();
		expect(this.publishingConfigMap, 'The operator did not create openvsx-server-extensions').not.undefined;
		const configuredExtensions: string[] = (this.publishingConfigMap?.data?.['extensions.list'] || '')
			.split('\n')
			.map((line: string): string => line.trim())
			.filter((line: string): boolean => line.length > 0 && !line.startsWith('#'));
		expect(configuredExtensions, 'This fresh-installation scenario requires an empty extensions.list').to.be.empty;
		// clearing extensions.list does not unpublish extensions. Refuse to modify a populated registry.
		expect(this.getPublishedExtensions().totalSize, 'This scenario requires a fresh, empty registry database').to.equal(0);
		this.emptyRegistryVerified = true;
		Logger.info('Verified the OpenVSX registry is empty');
	}

	publish(extensions: { source: string; id: string }[]): void {
		expect(this.emptyRegistryVerified, 'Verify the registry is empty before publishing test extensions').to.equal(true);
		// pod UIDs distinguish a new publishing run even when Kubernetes reuses a resource name.
		this.originalPublisherPodUids = this.getPods('openvsx-server-publisher').map((pod: RegistryPod): string => pod.metadata.uid);
		this.testExtensionIds = extensions.map((extension): string => extension.id.toLowerCase());
		this.publicationAttempted = true;
		Logger.info(`Publish ${extensions.length} extensions through extensions.list`);
		this.patch('configmap', 'openvsx-server-extensions', 'merge', {
			data: { 'extensions.list': extensions.map((extension): string => extension.source).join('\n') }
		});
	}

	getNewPublisherPods(): RegistryPod[] {
		return this.getPods('openvsx-server-publisher').filter(
			(pod: RegistryPod): boolean => !this.originalPublisherPodUids.includes(pod.metadata.uid)
		);
	}

	getPods(component: string): RegistryPod[] {
		// deployment labels exclude completed provisioning jobs whose pod names may share the prefix.
		const selector: string = ['openvsx-server', 'openvsx-database'].includes(component)
			? ` -l app.kubernetes.io/component=${component}`
			: '';
		const pods: { items: RegistryPod[] } = JSON.parse(this.execute(`get pods -n ${this.namespace}${selector} -o json`).stdout);
		return pods.items.filter(
			(pod: RegistryPod): boolean =>
				pod.metadata.name.startsWith(`${component}-`) &&
				(component !== 'openvsx-server' || !pod.metadata.name.startsWith('openvsx-server-publisher-'))
		);
	}

	async waitForReadyPods(component: string): Promise<void> {
		Logger.info(`Wait for ${component} pods to be Ready`);
		await this.waitFor((): boolean => {
			const pods: RegistryPod[] = this.getPods(component);
			return (
				pods.length > 0 &&
				pods.every(
					(pod: RegistryPod): boolean =>
						!pod.metadata.deletionTimestamp &&
						!!pod.status?.conditions?.some(
							(condition: { type: string; status: string }): boolean =>
								condition.type === 'Ready' && condition.status === 'True'
						)
				)
			);
		}, `Waiting for ${component} pods to be Ready`);
	}

	async restore(): Promise<void> {
		// setup may fail before sending any patch; in that case there are no registry changes to undo.
		if (!this.configurationAttempted || !this.originalCluster) {
			return;
		}
		const failures: Error[] = [];
		// attempt every restoration step and report failures together after all cleanup has been tried.
		const attempt: (title: string, action: () => void | Promise<void>) => Promise<void> = async (title, action): Promise<void> => {
			Logger.info(title);
			try {
				await action();
			} catch (err) {
				failures.push(new Error(`${title}: ${err instanceof Error ? err.message : String(err)}`));
			}
		};
		// stop further publishing before removing extensions, so cleanup cannot race with a publisher.
		if (this.publicationAttempted && this.publishingConfigMap) {
			await attempt('Restore extensions.list before stopping publishers', (): void =>
				this.restoreConfigMap(this.publishingConfigMap)
			);
			await attempt('Stop test publisher jobs', async (): Promise<void> => {
				for (const job of this.getPublisherJobs()) {
					if (!this.originalPublisherJobUids.includes(job.metadata.uid)) {
						await attempt(`Delete publisher ${job.metadata.name}`, (): void => {
							this.execute(
								`delete job ${job.metadata.name} -n ${this.namespace} --ignore-not-found=true --cascade=foreground --timeout=60s`
							);
						});
					}
				}
			});
			await attempt('Remove extensions published by this test', async (): Promise<void> => {
				// the database was verified empty before publishing. Include automatically published dependencies.
				const extensions: { namespace: string; name: string }[] = this.getPublishedExtensions().extensions;
				// purge the requested extensions before their dependencies to avoid dependency conflicts.
				extensions.sort(
					(left, right): number =>
						Number(this.testExtensionIds.includes(`${right.namespace}.${right.name}`.toLowerCase())) -
						Number(this.testExtensionIds.includes(`${left.namespace}.${left.name}`.toLowerCase()))
				);
				for (const extension of extensions) {
					await attempt(`Unpublish ${extension.namespace}.${extension.name}`, (): void => {
						const path: string = `${encodeURIComponent(extension.namespace)}/${encodeURIComponent(extension.name)}`;
						const details: { version: string; targetPlatform?: string; allVersions?: Record<string, string> } = JSON.parse(
							this.execute(
								`exec deployment/openvsx-server -n ${this.namespace} -- curl --fail --silent --show-error --max-time 30 'http://localhost:8080/openvsx/api/${path}'`
							).stdout
						);
						expect(details.version, `Missing published version for ${path}`).not.empty;
						// the purge API needs concrete versions and platforms; aliases such as "latest" are not versions.
						const versions: string[] = Object.keys(details.allVersions || {}).filter(
							(version: string): boolean => !['latest', 'pre-release'].includes(version)
						);
						const targets: { version: string; targetPlatform: string }[] = (
							versions.length > 0 ? versions : [details.version]
						).map((version: string): { version: string; targetPlatform: string } => ({
							version,
							targetPlatform: details.targetPlatform || 'universal'
						}));
						// purge frees the version records so the next run can publish the same pinned versions again.
						const script: string = `curl --fail --silent --show-error --max-time 30 -X POST -H 'Content-Type: application/json' --data ${this.quote(JSON.stringify(targets))} "http://localhost:8080/openvsx/admin/api/extension/${path}/purge?token=$OPENVSX_ADMIN_PAT"`;
						const result: { success?: string; error?: string } = JSON.parse(
							this.execute(`exec deployment/openvsx-server -n ${this.namespace} -- sh -c ${this.quote(script)}`).stdout
						);
						expect(result.error, `Failed to purge ${path}`).undefined;
						expect(result.success, `The registry did not confirm purging ${path}`).not.empty;
					});
				}
				await this.waitFor(
					(): boolean => this.getPublishedExtensions().totalSize === 0,
					'Waiting for test extensions to be removed'
				);
			});
		}
		await attempt('Restore original CheCluster configuration', (): void => {
			const current: RegistryCheCluster = this.getCluster();
			const operations: { op: string; path: string; value?: unknown }[] = [];
			// restore whole sections exactly, including removing fields that were originally absent.
			for (const component of ['openVSXRegistry', 'pluginRegistry'] as const) {
				const original: unknown = this.originalCluster?.spec.components[component];
				if (isDeepStrictEqual(original, current.spec.components[component])) {
					continue;
				}
				if (original !== undefined) {
					operations.push({ op: 'add', path: `/spec/components/${component}`, value: original });
				} else if (current.spec.components[component] !== undefined) {
					operations.push({ op: 'remove', path: `/spec/components/${component}` });
				}
			}
			if (operations.length > 0) {
				this.patch('checluster', current.metadata.name, 'json', operations);
			}
		});
		await attempt('Wait for the original operand state', async (): Promise<void> => {
			if (!this.originallyEnabled) {
				// disabling the operand also deletes its PVCs; wait for those temporary resources to disappear.
				await this.waitFor(
					(): boolean => this.getResourceNames().every((name: string): boolean => this.originalResources.includes(name)),
					'Waiting for temporary OpenVSX resources, including PVCs, to be removed'
				);
			} else {
				await this.waitForReadyPods('openvsx-server');
				await this.waitForReadyPods('openvsx-database');
			}
		});
		await attempt('Restore the original extensions ConfigMap', (): void => this.restoreConfigMap(this.originalConfigMap));
		if (this.originalPluginRegistryPresent) {
			await attempt('Wait for the original plugin registry', async (): Promise<void> => this.waitForReadyPods('plugin-registry'));
		}
		await attempt('Verify restored configuration', (): void => {
			const restored: RegistryCheCluster = this.getCluster();
			for (const component of ['openVSXRegistry', 'pluginRegistry'] as const) {
				expect(restored.spec.components[component], `${component} was not restored`).to.deep.equal(
					this.originalCluster?.spec.components[component]
				);
			}
			const restoredConfigMap: RegistryConfigMap | undefined = this.getConfigMap();
			expect(restoredConfigMap?.data, 'Original ConfigMap data was not restored').to.deep.equal(this.originalConfigMap?.data);
			expect(!!restoredConfigMap, 'Original ConfigMap presence was not restored').to.equal(!!this.originalConfigMap);
		});
		if (this.originalCluster.status?.openVSXURL !== undefined) {
			await attempt('Wait for the original registry URL', async (): Promise<void> => {
				await this.waitFor(
					(): boolean => this.getCluster().status?.openVSXURL === this.originalCluster?.status?.openVSXURL,
					'Waiting for the original effective registry URL'
				);
			});
		}
		if (failures.length > 0) {
			throw new AggregateError(failures, failures.map((failure: Error): string => failure.message).join('\n'));
		}
		Logger.info('Original OpenVSX configuration restored and verified');
	}

	private execute(command: string): ShellString {
		// capture output for JSON parsing and failure messages while keeping successful commands quiet.
		const result: ShellString = this.shellExecutor.executeCommand(`oc --request-timeout=30s ${command}`, { silent: true });
		expect(result.code, `OpenVSX command failed (exit ${result.code}): ${result.stderr || result.stdout}`).to.equal(0);
		return result;
	}

	private quote(value: string): string {
		// preserve JSON and nested scripts literally when passing them through the local shell.
		return `'${value.replace(/'/g, (quote: string): string => `${quote}\\${quote}${quote}`)}'`;
	}

	private patch(kind: string, name: string, type: string, patch: unknown): void {
		this.execute(`patch ${kind} ${name} -n ${this.namespace} --type=${type} -p ${this.quote(JSON.stringify(patch))}`);
	}

	private getCluster(): RegistryCheCluster {
		return JSON.parse(this.execute(`get checluster ${this.originalCluster?.metadata.name} -n ${this.namespace} -o json`).stdout);
	}

	private getConfigMap(): RegistryConfigMap | undefined {
		const result: ShellString = this.execute(
			`get configmap openvsx-server-extensions -n ${this.namespace} --ignore-not-found=true -o json`
		);
		return result.stdout.trim() ? JSON.parse(result.stdout) : undefined;
	}

	private restoreConfigMap(snapshot: RegistryConfigMap | undefined): void {
		// restore presence as well as data: the original ConfigMap may have been absent or deleted by the operator.
		const current: RegistryConfigMap | undefined = this.getConfigMap();
		if (!snapshot) {
			if (current) {
				this.execute(`delete configmap openvsx-server-extensions -n ${this.namespace} --ignore-not-found=true`);
			}
		} else if (current) {
			if (isDeepStrictEqual(snapshot.data, current.data)) {
				return;
			}
			if (snapshot.data !== undefined) {
				this.patch('configmap', 'openvsx-server-extensions', 'json', [{ op: 'add', path: '/data', value: snapshot.data }]);
			} else if (current.data !== undefined) {
				this.patch('configmap', 'openvsx-server-extensions', 'json', [{ op: 'remove', path: '/data' }]);
			}
		} else {
			// disabling the operand may delete this ConfigMap; recreate its saved contents without server-assigned metadata.
			const { name, namespace, labels, annotations, ownerReferences }: RegistryResource['metadata'] = snapshot.metadata;
			const resource: object = { ...snapshot, metadata: { name, namespace, labels, annotations, ownerReferences } };
			this.execute(`create -f - <<'OPENVSX_CONFIGMAP_EOF'\n${JSON.stringify(resource)}\nOPENVSX_CONFIGMAP_EOF`);
		}
	}

	private getPublisherJobs(): RegistryResource[] {
		const jobs: { items: RegistryResource[] } = JSON.parse(this.execute(`get jobs -n ${this.namespace} -o json`).stdout);
		return jobs.items.filter((job: RegistryResource): boolean => job.metadata.name.startsWith('openvsx-server-publisher'));
	}

	private getResourceNames(): string[] {
		return this.execute(`get deployment,service,pvc,secret,configmap,job,cronjob,pod -n ${this.namespace} -o name`)
			.stdout.split('\n')
			.filter((name: string): boolean => /^\S+\/openvsx-/.test(name));
	}

	private getPublishedExtensions(): { totalSize: number; extensions: { namespace: string; name: string }[] } {
		return JSON.parse(
			this.execute(
				`exec deployment/openvsx-server -n ${this.namespace} -- curl --fail --silent --show-error --max-time 30 'http://localhost:8080/openvsx/api/-/search?size=100'`
			).stdout
		);
	}

	private async waitFor(condition: () => boolean, message: string): Promise<void> {
		await this.driverHelper.getDriver().wait(
			async (): Promise<boolean> => {
				await this.driverHelper.wait(2000);
				return condition();
			},
			300000,
			message
		);
	}
}
