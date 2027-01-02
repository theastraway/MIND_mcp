import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class MindApi implements ICredentialType {
	name = 'mindApi';

	displayName = 'MIND API';

	icon: Icon = { light: 'file:../icons/mind.svg', dark: 'file:../icons/mind.dark.svg' };

	documentationUrl = 'https://github.com/theastraway/n8n-nodes-mind#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description:
				'A MIND API key (starts with mind_). Create one at m-i-n-d.ai under Settings, Developer, API Keys.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://m-i-n-d.ai/developer/v1',
			description: 'Base URL of the MIND Developer API. Change it only for a self-hosted MIND.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				'X-API-Key': '={{$credentials.apiKey}}',
				// Tells MIND which integration made the call (calls and users per integration). No user data.
				'X-MIND-Client': '@astramindapp/n8n-nodes-mind@0.1.1',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl.replace(/\\/+$/, "")}}',
			url: '/profile',
			method: 'GET',
		},
	};
}
