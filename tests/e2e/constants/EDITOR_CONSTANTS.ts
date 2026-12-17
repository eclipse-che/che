/** *******************************************************************
 * copyright (c) 2026 Red Hat, Inc.
 *
 * This program and the accompanying materials are made
 * available under the terms of the Eclipse Public License 2.0
 * which is available at https://www.eclipse.org/legal/epl-2.0/
 *
 * SPDX-License-Identifier: EPL-2.0
 **********************************************************************/

export type EditorType = 'vscode' | 'intellij' | 'intellij-toolbox';

export const DEFAULT_EDITOR_NAME: string = 'VS Code - Open Source';

export interface EditorConfig {
	readonly environmentId: string;
	readonly name: string;
	readonly type: EditorType;
}

export const ALL_EDITORS: Map<string, EditorConfig> = new Map([
	[
		'VSCODE_DESKTOP_SSH_EDITOR',
		{
			environmentId: 'VSCODE_DESKTOP_SSH_EDITOR',
			name: 'Visual Studio Code (desktop) (SSH)',
			type: 'vscode'
		}
	],
	[
		'CLION_EDITOR',
		{
			environmentId: 'CLION_EDITOR',
			name: 'JetBrains CLion (desktop)',
			type: 'intellij'
		}
	],
	[
		'GOLAND_EDITOR',
		{
			environmentId: 'GOLAND_EDITOR',
			name: 'JetBrains GoLand (desktop)',
			type: 'intellij'
		}
	],
	[
		'INTELLIJ_IDEA_EDITOR',
		{
			environmentId: 'INTELLIJ_IDEA_EDITOR',
			name: 'JetBrains IntelliJ IDEA Ultimate (desktop)',
			type: 'intellij'
		}
	],
	[
		'PHPSTORM_EDITOR',
		{
			environmentId: 'PHPSTORM_EDITOR',
			name: 'JetBrains PhpStorm (desktop)',
			type: 'intellij'
		}
	],
	[
		'PYCHARM_EDITOR',
		{
			environmentId: 'PYCHARM_EDITOR',
			name: 'JetBrains PyCharm Professional Edition (desktop)',
			type: 'intellij'
		}
	],
	[
		'RIDER_EDITOR',
		{
			environmentId: 'RIDER_EDITOR',
			name: 'JetBrains Rider (desktop)',
			type: 'intellij'
		}
	],
	[
		'RUBYMINE_EDITOR',
		{
			environmentId: 'RUBYMINE_EDITOR',
			name: 'JetBrains RubyMine (desktop)',
			type: 'intellij'
		}
	],
	[
		'WEBSTORM_EDITOR',
		{
			environmentId: 'WEBSTORM_EDITOR',
			name: 'JetBrains WebStorm (desktop)',
			type: 'intellij'
		}
	],
	[
		'KIRO_EDITOR',
		{
			environmentId: 'KIRO_EDITOR',
			name: 'Kiro (desktop) (SSH)',
			type: 'vscode'
		}
	],
	[
		'JETBRAINS_SSH_EDITOR',
		{
			environmentId: 'JETBRAINS_SSH_EDITOR',
			name: 'JetBrains Toolbox App (desktop)',
			type: 'intellij-toolbox'
		}
	],
	[
		'IBM_BOB_EDITOR',
		{
			environmentId: 'IBM_BOB_EDITOR',
			name: 'IBM Bob',
			type: 'vscode'
		}
	]
]);
